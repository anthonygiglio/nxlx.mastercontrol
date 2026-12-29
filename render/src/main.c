// SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//
// mctl-render (project-log/DECISIONS.md, D95 and D98): the box's own renderer behind the socket the one mpv had.
//
//   two video layers  two libmpv cores (render API), each drawing its clip, with its brightness, zoom, pan,
//                     rotation, flips and its user shaders (effects, generators), into a texture at the internal
//                     size. One is on the screen (the front: the socket speaks to it); the other is idle and costs
//                     nothing, except while a crossfade runs: then it holds the outgoing clip (phase 2, D98). These
//                     two are source 1
//   sources 2 to N    one libmpv core each (D101), playing a clip of its own, muted, into a texture of its own at
//                     the internal size; idle until something is loaded into it, and then it costs nothing. The
//                     mapping's final pass reads them by name (SOURCEk); without a mapping only source 1 is seen
//   the compositor    while a crossfade runs, mixes the two textures by real opacity at the internal size, once a
//                     vblank, and hands the mix to the final pass; a wipe or a slide is the same stage with the
//                     picture cut along an edge instead of mixed (D111); otherwise there is no such pass
//   the final pass    scales the picture to the screen; with a mapping it is the mapping's own OUTPUT shader. It may
//                     draw at 720 lines and leave the rest to the display's scaler (D108); the screen's size stays
//   the text layer    a second libmpv that plays nothing draws overlays and show-text at the screen's size, laid
//                     over the final picture while something is on it
//
// Usage: mctl-render --socket=PATH [--drm-device=/dev/dri/cardN] [--drm-connector=NAME] [--drm-mode=WxH@R|N]
//                   [--detail=LINES|output] [--hwdec=NAME] [--audio-device=NAME] [--fast] [--skip-deblock]
//                   [--every-vblank] [--sources=N] [--fx-fps=N] [--final=auto|720] [--headless=WxH] [--frames=N] [--verbose]
#define _GNU_SOURCE
#include "mctl.h"
#include "json.h"

#include <errno.h>
#include <fcntl.h>
#ifdef __GLIBC__
#include <malloc.h>
#endif
#include <math.h>
#include <sched.h>
#include <signal.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

#include <EGL/egl.h>
#include <mpv/render_gl.h>

App app = { .lock = PTHREAD_MUTEX_INITIALIZER, .cond = PTHREAD_COND_INITIALIZER, .wake_fd = { -1, -1 } };
const char *const BLEND_NAMES[BLENDS] = { "normal" };
const Move MOVE_LIST[MOVES] = {
    { "wipe-from-left", 0, 1, 0 }, { "wipe-from-right", 0, 0, 0 }, { "wipe-from-top", 1, 1, 0 }, { "wipe-from-bottom", 1, 0, 0 },
    { "slide-left", 0, 0, 1 }, { "slide-right", 0, 1, 1 }, { "slide-up", 1, 0, 1 }, { "slide-down", 1, 1, 1 } };
static volatile sig_atomic_t g_signal;

double now_s(void)
{
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (double)t.tv_sec + t.tv_nsec * 1e-9;
}

void logf_(const char *fmt, ...)
{
    char line[600];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(line, sizeof line, fmt, ap);
    va_end(ap);
    fprintf(stderr, "mctl-render: %s\n", line);
}

void wake_render(void)
{
    if (app.wake_fd[1] >= 0) {
        char c = 1;
        ssize_t r = write(app.wake_fd[1], &c, 1);
        (void)r;
    }
}

static void on_signal(int s)
{
    g_signal = s;
    wake_render();
}

/* ---- the heap (J-157) ---------------------------------------------------------------------------------------------- */
// glibc serves a block of HEAP_MMAP_THRESHOLD or more by a mapping of its own, given back to the system when it is
// freed. Left alone, glibc raises that threshold to the size of every such block freed, up to 32 MiB: after the first
// 4K frame or large packet freed, every decoder's frames and packets came from the two arenas (D114), and each crossfade
// left them more cut up. The heap held what it freed: on node-03 (2026-11-14) the renderer grew from 62 to 782 MB in 50
// crossfades with software decoding and to 1,148 MB with hardware decoding, and to 1,905 MB in an hour, while what was
// in use stayed with the clip on the screen (2026-11-15: 113 to 360 MB in use, 452 MB free and held). A fixed threshold
// turns the raising off; the frame pools and the cores' caches are made of such blocks, so a clip that goes gives its
// memory back. MALLOC_MMAP_THRESHOLD_, or glibc.malloc.mmap_threshold in GLIBC_TUNABLES, in the environment (nxlx.env)
// wins, as an operator's word should.
//
// Blocks under the threshold still come from the arenas, and what a clip leaves there is not given back by itself (the
// review of #296: about 0.8 MB a fade at 720p, whose chroma planes are just under 256 KiB). So when a video layer's file
// has ended (the outgoing clip of a crossfade, or a clip a load replaced: its decoders are closed by then), a thread of its
// own trims the heap with malloc_trim, which gives back the free pages inside the arenas too. At most one trim a second,
// a moment after the end, never on the render thread; how long they take is counted (`mctl-heap`).
#ifndef HEAP_MMAP_THRESHOLD
#define HEAP_MMAP_THRESHOLD (128 * 1024)
#endif
#define HEAP_TRIM_DELAY 0.3             // seconds after a file's end: the core's last frees come first
#define HEAP_TRIM_GAP 1.0               // seconds between two trims at least

#ifdef __GLIBC__
static pthread_t trim_thread;
static int trim_running, trim_wanted, trim_stop;
static pthread_mutex_t trim_lock = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t trim_cond = PTHREAD_COND_INITIALIZER;

static void heap_setup(void)
{
    const char *tun = getenv("GLIBC_TUNABLES");
    if (getenv("MALLOC_MMAP_THRESHOLD_") || (tun && strstr(tun, "glibc.malloc.mmap_threshold"))) return;
    if (mallopt(M_MMAP_THRESHOLD, HEAP_MMAP_THRESHOLD)) app.heap_threshold = HEAP_MMAP_THRESHOLD;
    else LOG("malloc's threshold for mapped blocks could not be set");
}

static void *trim_loop(void *arg)
{
    (void)arg;
    double last = -1e9;
    pthread_mutex_lock(&trim_lock);
    while (!trim_stop) {
        if (!trim_wanted) { pthread_cond_wait(&trim_cond, &trim_lock); continue; }
        pthread_mutex_unlock(&trim_lock);
        double wait = HEAP_TRIM_DELAY, t = now_s();
        if (t + wait < last + HEAP_TRIM_GAP) wait = last + HEAP_TRIM_GAP - t;
        struct timespec ts = { (time_t)wait, (long)((wait - (double)(time_t)wait) * 1e9) };
        nanosleep(&ts, NULL);
        pthread_mutex_lock(&trim_lock);
        trim_wanted = 0;                // the ends that came while it waited are this trim's too
        if (trim_stop) break;
        pthread_mutex_unlock(&trim_lock);
        double t0 = now_s();
        malloc_trim(0);
        last = now_s();
        long us = (long)((last - t0) * 1e6);
        __atomic_add_fetch(&app.heap_trims, 1, __ATOMIC_RELAXED);
        __atomic_add_fetch(&app.heap_trim_us, us, __ATOMIC_RELAXED);
        long was = __atomic_load_n(&app.heap_trim_us_max, __ATOMIC_RELAXED);
        while (us > was && !__atomic_compare_exchange_n(&app.heap_trim_us_max, &was, us, 0, __ATOMIC_RELAXED, __ATOMIC_RELAXED)) {}
        pthread_mutex_lock(&trim_lock);
    }
    pthread_mutex_unlock(&trim_lock);
    return NULL;
}

static void heap_trim_start(void)
{
    if (pthread_create(&trim_thread, NULL, trim_loop, NULL) == 0) trim_running = 1;
    else LOG("no thread to trim the heap: it is not trimmed after a clip");
}

// a video layer's file has ended (its event thread)
static void heap_trim_soon(void)
{
    pthread_mutex_lock(&trim_lock);
    trim_wanted = 1;
    pthread_cond_signal(&trim_cond);
    pthread_mutex_unlock(&trim_lock);
}

static void heap_trim_end(void)
{
    if (!trim_running) return;
    pthread_mutex_lock(&trim_lock);
    trim_stop = 1;
    pthread_cond_signal(&trim_cond);
    pthread_mutex_unlock(&trim_lock);
    pthread_join(trim_thread, NULL);
    trim_running = 0;
}
#else
// not glibc (musl, say): its malloc gives freed memory back on its own terms, and none of the above applies
static void heap_setup(void) {}
static void heap_trim_start(void) {}
static void heap_trim_soon(void) {}
static void heap_trim_end(void) {}
#endif

/* ---- options ------------------------------------------------------------------------------------------------------- */
static int opt(const char *a, const char *name, const char **val)
{
    size_t n = strlen(name);
    if (strncmp(a, name, n) || a[n] != '=') return 0;
    *val = a + n + 1;
    return 1;
}

static int parse_args(int argc, char **argv, Cfg *c)
{
    *c = (Cfg){ .hwdec = "no", .detail = 0, .sources = 1, .fx_fps = 30 };
    for (int i = 1; i < argc; i++) {
        const char *a = argv[i], *v;
        if (opt(a, "--socket", &v)) c->socket_path = v;
        else if (opt(a, "--drm-device", &v)) c->drm_device = v;
        else if (opt(a, "--drm-connector", &v)) c->drm_connector = v;
        else if (opt(a, "--drm-mode", &v)) c->drm_mode = v;
        else if (opt(a, "--detail", &v)) {
            if (!strcmp(v, "output")) c->detail = 0;
            else {
                char *e;
                long d = strtol(v, &e, 10);
                if (*e || d < 16 || d > 4320) { LOG("--detail is a number of lines from 16 to 4320, or output"); return -1; }
                c->detail = (int)d;
            }
        } else if (opt(a, "--hwdec", &v)) {
            for (const char *p = v; *p; p++)
                if (!((*p >= 'a' && *p <= 'z') || (*p >= '0' && *p <= '9') || *p == '-' || *p == ',')) { LOG("--hwdec: not a name"); return -1; }
            c->hwdec = v;
        } else if (opt(a, "--audio-device", &v)) c->audio_device = v;
        else if (opt(a, "--headless", &v)) {
            if (sscanf(v, "%dx%d", &c->headless_w, &c->headless_h) != 2 || c->headless_w < 16 || c->headless_h < 16
                || c->headless_w > 7680 || c->headless_h > 4320) { LOG("--headless=WxH"); return -1; }
        } else if (opt(a, "--sources", &v)) {
            char *e;
            long k = strtol(v, &e, 10);
            if (*e || k < 1 || k > MAX_SOURCES) { LOG("--sources is a number from 1 to %d", MAX_SOURCES); return -1; }
            c->sources = (int)k;
        } else if (opt(a, "--final", &v)) {
            if (!strcmp(v, "auto")) c->final_mode = FINAL_AUTO;
            else if (!strcmp(v, "720")) c->final_mode = FINAL_720;
            else { LOG("--final is auto or 720"); return -1; }
        } else if (opt(a, "--fx-fps", &v)) {
            char *e;
            long k = strtol(v, &e, 10);
            if (*e || k < 1 || k > 240) { LOG("--fx-fps is a number from 1 to 240"); return -1; }
            c->fx_fps = (int)k;
        } else if (opt(a, "--frames", &v)) c->frames = atoi(v);
        else if (!strcmp(a, "--fast")) c->fast = 1;
        else if (!strcmp(a, "--skip-deblock")) c->skip_deblock = 1;
        else if (!strcmp(a, "--every-vblank")) c->every_vblank = 1;
        else if (!strcmp(a, "--verbose")) c->verbose = 1;
#ifdef NXLX_RENDER_TEST_HOOKS
        else if (!strcmp(a, "--version")) { printf("mctl-render %s (with test hooks)\n", MCTL_VERSION); exit(0); }
#else
        else if (!strcmp(a, "--version")) { printf("mctl-render %s\n", MCTL_VERSION); exit(0); }
#endif
        else { LOG("unknown argument: %s", a); return -1; }
    }
    if (!c->socket_path) { LOG("--socket=PATH is needed"); return -1; }
    return 0;
}

/* ---- the libmpv instances ------------------------------------------------------------------------------------------- */
typedef struct {
    mpv_handle *h;
    mpv_render_context *rc;
    GLuint tex, fbo;
    int w, h_;
    int dirty;
    pthread_t events;
    int have_events;
    int index;                  // 0 or 1 for source 1's layers, k for source k (D101), -1 for the text layer
    int changed, seen;          // its end of a file and change of its output (event thread), and the count drawn for
} Layer;

static Layer video[MAX_LAYERS], text;
#define SMALL_CACHE "32MiB"
#define SMALL_BACK "16MiB"

// libmpv's GL fences. mpv 0.40 and 0.41 make a fence at the end of every mpv_render_context_render
// (ra_gl_ctx_submit_frame, video/out/opengl/context.c) for a swap that never comes with the render API, so nothing
// ever deletes it (mpv's own fix: f74adc4, "require swap_buffers param for FenceSync", after 0.41). On the Pi's V3D
// every GL fence holds a sync file: about 1000 frames in, the process had no file descriptor left, every fence after
// failed with Mesa's "Export failed" (v3d_pipe_flush, src/gallium/drivers/v3d/v3d_context.c), and the socket could
// take no more clients (2026-10-18). mpv asks this program for its GL functions, so glFenceSync and glDeleteSync are
// passed through two counting wrappers, and after each render the fence mpv made last in it is deleted here: that
// is the frame's fence, since done_frame is the last thing mpv does in a render. mpv's other fences (a texture upload
// from a mapped buffer, video/out/opengl/ra_gl.c) are always made right after a glDeleteSync of the one before and
// are mpv's to delete; a fence made right after a delete is never taken, so an mpv that no longer leaks loses
// nothing either. Render thread only.
typedef GLsync (GL_APIENTRYP FenceSyncFn)(GLenum, GLbitfield);
typedef void (GL_APIENTRYP DeleteSyncFn)(GLsync);
static FenceSyncFn real_fence_sync;
static DeleteSyncFn real_delete_sync;
static GLsync render_last_fence;        // the last fence made during the render in progress
static int render_last_after_delete;    // ... and whether it came right after a glDeleteSync
static int last_call_delete;

static GLsync GL_APIENTRY count_fence_sync(GLenum cond, GLbitfield flags)
{
    GLsync s = real_fence_sync(cond, flags);
    if (s) {
        app.fences++;
        render_last_fence = s;
        render_last_after_delete = last_call_delete;
    }
    last_call_delete = 0;
    return s;
}

static void GL_APIENTRY count_delete_sync(GLsync s)
{
    if (s) app.fences--;
    if (s && s == render_last_fence) render_last_fence = NULL;
    last_call_delete = 1;
    real_delete_sync(s);
}

// libmpv's GL objects, counted the same way (phase 2, D98): a crossfade loads a clip into a core that was idle and
// stops the other one, again and again in a show, and whatever libmpv makes for a clip and does not give back would
// pile up. `gl-objects` in the mctl-render property is the number it holds now; a test runs many fades and looks.
typedef void (GL_APIENTRYP GenFn)(GLsizei, GLuint *);
typedef void (GL_APIENTRYP DelFn)(GLsizei, const GLuint *);
static GenFn real_gen[4];
static DelFn real_del[4];
static const char *const GEN_NAMES[4] = { "glGenTextures", "glGenFramebuffers", "glGenRenderbuffers", "glGenBuffers" };
static const char *const DEL_NAMES[4] = { "glDeleteTextures", "glDeleteFramebuffers", "glDeleteRenderbuffers", "glDeleteBuffers" };

static void count_gen(int k, GLsizei n, GLuint *names)
{
    real_gen[k](n, names);
    long made = 0;
    for (GLsizei i = 0; i < n; i++) made += names[i] != 0;
    __atomic_add_fetch(&app.gl_objects, made, __ATOMIC_RELAXED);
}
static void count_del(int k, GLsizei n, const GLuint *names)
{
    long gone = 0;
    for (GLsizei i = 0; names && i < n; i++) gone += names[i] != 0;
    __atomic_sub_fetch(&app.gl_objects, gone, __ATOMIC_RELAXED);
    real_del[k](n, names);
}
static void GL_APIENTRY gen0(GLsizei n, GLuint *p) { count_gen(0, n, p); }
static void GL_APIENTRY gen1(GLsizei n, GLuint *p) { count_gen(1, n, p); }
static void GL_APIENTRY gen2(GLsizei n, GLuint *p) { count_gen(2, n, p); }
static void GL_APIENTRY gen3(GLsizei n, GLuint *p) { count_gen(3, n, p); }
static void GL_APIENTRY del0(GLsizei n, const GLuint *p) { count_del(0, n, p); }
static void GL_APIENTRY del1(GLsizei n, const GLuint *p) { count_del(1, n, p); }
static void GL_APIENTRY del2(GLsizei n, const GLuint *p) { count_del(2, n, p); }
static void GL_APIENTRY del3(GLsizei n, const GLuint *p) { count_del(3, n, p); }
static const GenFn GEN_WRAP[4] = { gen0, gen1, gen2, gen3 };
static const DelFn DEL_WRAP[4] = { del0, del1, del2, del3 };

static void *get_proc(void *ctx, const char *name)
{
    (void)ctx;
    void *p = (void *)eglGetProcAddress(name);
    if (p && !strcmp(name, "glFenceSync")) { real_fence_sync = (FenceSyncFn)p; return (void *)count_fence_sync; }
    if (p && !strcmp(name, "glDeleteSync")) { real_delete_sync = (DeleteSyncFn)p; return (void *)count_delete_sync; }
    for (int k = 0; p && k < 4; k++) {
        if (!strcmp(name, GEN_NAMES[k])) { real_gen[k] = (GenFn)p; return (void *)GEN_WRAP[k]; }
        if (!strcmp(name, DEL_NAMES[k])) { real_del[k] = (DelFn)p; return (void *)DEL_WRAP[k]; }
    }
    return p;
}
static void on_update(void *ctx) { (void)ctx; wake_render(); }

static volatile int events_stop;

// A loop that cannot go on (D118): the file of a generated list is gone at a join, so mpv's loop-file seeks to the start,
// reaches the end at once and seeks again, for ever, with nothing drawn (measured on a Pi 4, plain mpv: 7000 turns a
// second, two cores busy, never idle). Nothing else restarts this fast with no frame between: a clip is at least a frame
// long, and a person or a controller seeks far slower. The loop is taken off and the file ends as any other does, on its
// own layer and no other.
#define SPIN_GAP 0.02                   // seconds between two restarts that count as one turn of such a loop
#define SPIN_TURNS 20

// That seek is not only wasted: after a failed open at a join, FFmpeg's concat demuxer can seek through a context it no
// longer has (a null pointer in avformat_seek_file, seen with FFmpeg 7.1 and 8.0 on this program in CI and on a desk), and
// the whole renderer falls. The demuxer reads ahead of the picture, so its complaint comes while frames are still to
// show: the loop is taken off then, the buffered frames play out, and the file ends with no seek at all. Only for a file
// that has played: an open that a newer load cuts short says the same words, and the new file's loop is not to be touched.
static int file_is_lost(const mpv_event_log_message *m)
{
    return (!strcmp(m->prefix, "ffmpeg/demuxer") && strstr(m->text, "concat: Impossible to open"))
           || (!strcmp(m->prefix, "lavf") && strstr(m->text, "treating it as fatal error"));
}

// The words above also come from a plain clip with one bad read, and there the loop itself is the way on: it starts again
// and the show goes on. So the loop comes off a generated list only (spinning is caught for any file, below).
static int plays_a_list(mpv_handle *h)
{
    static const char tail[] = ".ffconcat";
    char *path = mpv_get_property_string(h, "path");
    size_t n = path ? strlen(path) : 0, t = sizeof tail - 1;
    int yes = n > t && !strcmp(path + n - t, tail);
    mpv_free(path);
    return yes;
}

// Three lines that fill the log on a node and say nothing true about it (J-135): FFmpeg probing for NVIDIA's decoder and for a
// Vulkan driver, which a Pi or an Intel PC may not have. Through mpv's log they come from the module "ffmpeg" (FFmpeg's own
// log, no sub-name) as "AVHWDeviceContext: Cannot load libcuda.so.1", "AVHWDeviceContext: Could not dynamically load CUDA" and
// "AVHWDeviceContext: Instance creation failure: VK_ERROR_INCOMPATIBLE_DRIVER". The prefix before the colon varies with the
// FFmpeg version, so the match is on the words after it; any other Vulkan error is kept. Matched by module and exact words, and
// only when the log is not verbose: no module is silenced, every other line of the same module still reaches the log.
// (libpipewire's "pw.conf" line is not here: it goes to stderr without passing mpv, and the unit's PIPEWIRE_DEBUG=0 stops it.)
static int from_ffmpeg(const mpv_event_log_message *m)
{
    return !strcmp(m->prefix, "ffmpeg") || !strncmp(m->prefix, "ffmpeg/", 7);
}

static int known_noise(const mpv_event_log_message *m)
{
    return from_ffmpeg(m) && (strstr(m->text, "Cannot load libcuda.so.1") || strstr(m->text, "Could not dynamically load CUDA")
                              || strstr(m->text, "Instance creation failure: VK_ERROR_INCOMPATIBLE_DRIVER"));
}

// A warning from a decoder or a demuxer is of one clip, and mpv's line does not say which. These are the modules that
// speak for the clip being opened or played; the clip's name is added to their lines (a log can then say which file
// has the SEI or timescale trouble).
static int speaks_for_a_clip(const mpv_event_log_message *m)
{
    return from_ffmpeg(m) || !strcmp(m->prefix, "vd") || !strcmp(m->prefix, "ad")
           || !strcmp(m->prefix, "demux") || !strcmp(m->prefix, "lavf") || !strcmp(m->prefix, "cplayer");
}

// A file name made fit for a log line: valid UTF-8 only (an invalid byte, a control character, a C1 control or a ']' becomes
// '?'), never cut inside a character, at most cap - 1 bytes. A name is the owner's or a drive's; it must not be able to
// break a log line, and journald keeps a line that is not UTF-8 as a blob.
static void clean_name(const char *in, char *out, size_t cap)
{
    size_t o = 0;
    const unsigned char *p = (const unsigned char *)in;
    while (*p && o + 1 < cap) {
        int n = 1;
        unsigned c = *p;
        if (c >= 0xC2 && c <= 0xDF) n = 2;
        else if (c >= 0xE0 && c <= 0xEF) n = 3;
        else if (c >= 0xF0 && c <= 0xF4) n = 4;
        int ok = n == 1 ? c >= 0x20 && c < 0x7f && c != ']' : 1;
        for (int k = 1; ok && k < n; k++) if ((p[k] & 0xC0) != 0x80) ok = 0;         // also stops at the end of the string
        if (ok && n == 2 && c == 0xC2 && p[1] < 0xA0) ok = 0;                          // C1 controls
        if (ok && n == 3 && ((c == 0xE0 && p[1] < 0xA0) || (c == 0xED && p[1] >= 0xA0))) ok = 0;   // overlong, surrogates
        if (ok && n == 4 && ((c == 0xF0 && p[1] < 0x90) || (c == 0xF4 && p[1] >= 0x90))) ok = 0;
        if (!ok) { out[o++] = '?'; p++; continue; }
        if (o + n >= cap) break;                                                       // a whole character or none
        for (int k = 0; k < n; k++) out[o++] = (char)p[k];
        p += n;
    }
    out[o] = 0;
}

// The name of the file the layer has been given, kept by the event thread: asked at the start of a file, in the order of the
// events, so a line queued before the next file starts is of the file that was playing then. Empty when there is none.
static void clip_name(mpv_handle *h, char *out, size_t cap)
{
    out[0] = 0;
    char *f = mpv_get_property_string(h, "filename");
    if (!f) return;
    clean_name(f, out, cap);
    mpv_free(f);
}

static void *event_loop(void *arg)
{
    Layer *l = arg;
    mpv_handle *h = l->h;
    int i = l->index;
    char clip[160];
    clip[0] = 0;
    double restart_at = -1e9;
    long restart_drawn = -1;
    int turns = 0;
    while (!events_stop) {
        mpv_event *ev = mpv_wait_event(h, 0.5);
        if (ev->event_id == MPV_EVENT_SHUTDOWN) break;
        if (ev->event_id == MPV_EVENT_START_FILE || ev->event_id == MPV_EVENT_FILE_LOADED) clip_name(h, clip, sizeof clip);
        if (ev->event_id == MPV_EVENT_IDLE) clip[0] = 0;
        if (i >= 0) {
            if (ev->event_id == MPV_EVENT_VIDEO_RECONFIG || ev->event_id == MPV_EVENT_END_FILE || ev->event_id == MPV_EVENT_IDLE) {
                // libmpv asks for no new frame when its video ends (a Stop): the layer is drawn once more, which gives
                // its empty picture. Before, the last picture stayed unless a late redraw of mpv's happened to come after.
                __atomic_add_fetch(&l->changed, 1, __ATOMIC_RELEASE);
                wake_render();
            }
            if (ev->event_id == MPV_EVENT_START_FILE) __atomic_add_fetch(&app.starts[i], 1, __ATOMIC_RELEASE);
            if (ev->event_id == MPV_EVENT_END_FILE) heap_trim_soon();     // its decoders are closed: the heap is trimmed (J-157)
            if (ev->event_id == MPV_EVENT_COMMAND_REPLY && ev->reply_userdata == STOP_REPLY)
                __atomic_add_fetch(&app.stops_done[i], 1, __ATOMIC_RELEASE);
            if (ev->event_id == MPV_EVENT_PROPERTY_CHANGE) {
                mpv_event_property *p = ev->data;
                if (p && p->format == MPV_FORMAT_FLAG && p->data && !strcmp(p->name, "idle-active"))
                    __atomic_store_n(&app.idle[i], *(int *)p->data, __ATOMIC_RELEASE);
                if (p && p->format == MPV_FORMAT_FLAG && p->data && !strcmp(p->name, "pause"))
                    __atomic_store_n(&app.paused[i], *(int *)p->data, __ATOMIC_RELEASE);
            }
            if (ev->event_id == MPV_EVENT_PLAYBACK_RESTART) {
                __atomic_store_n(&app.restart_of[i], __atomic_load_n(&app.starts[i], __ATOMIC_ACQUIRE), __ATOMIC_RELEASE);
                wake_render();
                double t = now_s();
                long drawn = __atomic_load_n(&app.layer_drawn[i], __ATOMIC_RELAXED);
                turns = t - restart_at < SPIN_GAP && drawn == restart_drawn ? turns + 1 : 0;
                restart_at = t;
                restart_drawn = drawn;
                if (turns == SPIN_TURNS) {
                    LOG("layer %d: its file restarts without a frame; the loop is taken off and it ends", i);
                    mpv_set_property_string(h, "loop-file", "no");
                }
            }
            if (ev->event_id == MPV_EVENT_END_FILE && ev->data
                && ((mpv_event_end_file *)ev->data)->reason == MPV_END_FILE_REASON_ERROR) {
                __atomic_store_n(&app.failed_of[i], __atomic_load_n(&app.starts[i], __ATOMIC_ACQUIRE), __ATOMIC_RELEASE);
                wake_render();
            }
        }
        if (ev->event_id == MPV_EVENT_LOG_MESSAGE) {
            mpv_event_log_message *m = ev->data;
            size_t n = strlen(m->text);
            if (i >= 0 && file_is_lost(m) && __atomic_load_n(&app.restart_of[i], __ATOMIC_ACQUIRE) == __atomic_load_n(&app.starts[i], __ATOMIC_ACQUIRE) && plays_a_list(h)) {
                LOG("layer %d: its file cannot be read any more; the loop is taken off and it ends", i);
                mpv_set_property_string(h, "loop-file", "no");
            }
            char who[24];
            if (i < 0) snprintf(who, sizeof who, "text");
            else if (i < LAYERS) snprintf(who, sizeof who, "video %d", i);
            else snprintf(who, sizeof who, "source %d", i);
            if (!app.cfg->verbose && known_noise(m)) continue;
            int named = i >= 0 && clip[0] && speaks_for_a_clip(m);
            LOG("%s %s%s%s%s: %.*s", who, m->prefix, named ? " [" : "", named ? clip : "", named ? "]" : "", (int)(n && m->text[n - 1] == '\n' ? n - 1 : n), m->text);
        }
    }
    return NULL;
}

static int set(mpv_handle *h, const char *k, const char *v)
{
    int r = mpv_set_option_string(h, k, v);
    if (r < 0) LOG("mpv option %s=%s: %s", k, v, mpv_error_string(r));
    return r;
}

// A hardening option (nothing a file can point elsewhere) that mpv rejects is fatal at start: running without it
// would be running with the media able to name other files, scripts or programs.
static int hard_failed;
static void hard(mpv_handle *h, const char *k, const char *v)
{
    if (set(h, k, v) < 0) { hard_failed = 1; LOG("fatal: the option %s is needed and mpv does not take it", k); }
}

static int target(Layer *l, int w, int h)
{
    l->w = w;
    l->h_ = h;
    glGenTextures(1, &l->tex);
    glBindTexture(GL_TEXTURE_2D, l->tex);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, w, h, 0, GL_RGBA, GL_UNSIGNED_BYTE, NULL);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glGenFramebuffers(1, &l->fbo);
    glBindFramebuffer(GL_FRAMEBUFFER, l->fbo);
    glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, l->tex, 0);
    if (glCheckFramebufferStatus(GL_FRAMEBUFFER) != GL_FRAMEBUFFER_COMPLETE) return -1;
    glClearColor(0, 0, 0, 0);
    glClear(GL_COLOR_BUFFER_BIT);
    return 0;
}

#ifdef NXLX_RENDER_TEST_HOOKS
// For the tests only, and only in a build made with `make TEST_HOOKS=1` (CI; the box's own build has none):
// NXLX_RENDER_TEST_SLOW_START=<ms> waits that long after the text core's mpv_initialize, as a loaded machine may, so
// that the core is surely idle before anything else is done to it (tests/test_mctl_render.py).
static void slow_start(void)
{
    const char *v = getenv("NXLX_RENDER_TEST_SLOW_START");
    long ms = v ? strtol(v, NULL, 10) : 0;
    if (ms <= 0 || ms > 5000) return;
    struct timespec t = { ms / 1000, (ms % 1000) * 1000000L };
    nanosleep(&t, NULL);
}
#endif

static void send_stop(mpv_handle *h, int i)
{
    const char *stop[] = { "stop", NULL };
    int r = mpv_command_async(h, STOP_REPLY, stop);
    if (r >= 0) return;
    __atomic_sub_fetch(&app.stops_asked[i], 1, __ATOMIC_RELEASE);      // no stop, so no reply to wait for
    LOG("layer %d: the stop at the end of a fade was refused: %s", i, mpv_error_string(r));
}

#ifdef NXLX_RENDER_TEST_HOOKS
// NXLX_RENDER_TEST_SLOW_STOP=<ms> holds back the stop that ends a fade until the next fade has loaded, or for that long,
// as a core busy with its clip reaches it after a blocking command (tests/test_mctl_render.py). The hold stays well under
// STOP_WAIT, or the load goes ahead without the stop and the test sees what it is there to catch.
static mpv_handle *held_stop;
static int held_layer;
static double held_until;

static void send_held_stop(int phase)
{
    if (!held_stop || (phase != FADE_WAITING && now_s() < held_until)) return;
    send_stop(held_stop, held_layer);
    held_stop = NULL;
}
#endif

// Stops layer i, the outgoing layer of a fade that has ended. The stop is counted first, so whoever sees the fade off
// sees the stop owed too.
static void stop_outgoing(mpv_handle *h, int i)
{
    __atomic_add_fetch(&app.stops_asked[i], 1, __ATOMIC_RELEASE);
#ifdef NXLX_RENDER_TEST_HOOKS
    const char *v = getenv("NXLX_RENDER_TEST_SLOW_STOP");
    long ms = v ? strtol(v, NULL, 10) : 0;
    if (ms > 0 && ms <= 5000) {
        held_stop = h;
        held_layer = i;
        held_until = now_s() + ms / 1000.0;
        return;
    }
#endif
    send_stop(h, i);
}

static int layer_render_context(Layer *l)
{
    int adv = 0;
    mpv_opengl_init_params gl = { .get_proc_address = get_proc };
    mpv_render_param params[] = {
        { MPV_RENDER_PARAM_API_TYPE, (void *)MPV_RENDER_API_TYPE_OPENGL },
        { MPV_RENDER_PARAM_OPENGL_INIT_PARAMS, &gl },
        { MPV_RENDER_PARAM_ADVANCED_CONTROL, &adv },
        { 0 } };
    if (mpv_render_context_create(&l->rc, l->h, params) < 0) return -1;
    mpv_render_context_set_update_callback(l->rc, on_update, NULL);
    return 0;
}

static int layer_open(Layer *l, int index, const Cfg *c, int w, int h)
{
    int is_text = index < 0;
    l->index = index;
    l->h = mpv_create();
    if (!l->h) return -1;
    // first, so that what goes wrong while the core starts (the text core's window is made then) reaches the journal
    mpv_request_log_messages(l->h, c->verbose ? "info" : "warn");
    // as classic mpv is started (mctl/player.py, mpv_command): media only, nothing a file can point elsewhere
    hard(l->h, "config", "no");
    set(l->h, "vo", "libmpv");
    set(l->h, "idle", "yes");
    // A video core's force-window is turned on only once its render context exists (below): set before, the core
    // tried to make its window before there was one ("No render context set") and raced the render context's
    // creation. The text core is different (below).
    set(l->h, "force-window", "no");
    set(l->h, "keep-open", "no");
    set(l->h, "osd-level", "0");
    set(l->h, "terminal", "no");
    hard(l->h, "input-default-bindings", "no");
    hard(l->h, "input-vo-keyboard", "no");
    hard(l->h, "load-unsafe-playlists", "no");
    hard(l->h, "access-references", "no");
    hard(l->h, "sub-auto", "no");
    hard(l->h, "audio-file-auto", "no");
    hard(l->h, "ytdl", "no");
    hard(l->h, "load-scripts", "no");
    hard(l->h, "load-auto-profiles", "no");
    // No compiled shaders on disk, on every core: config=no does not stop mpv's shader cache everywhere. On 0.37 the
    // "cache" folder is not one that config=no clears (options/path.c), so every core wrote $XDG_CACHE_HOME/mpv; on
    // 0.40 and 0.41 it is cleared only by mpv_initialize, and the text core's render context is made before that.
    // The option (a flag) is in 0.37, 0.40 and 0.41 alike (the review of #162, and its CI on 0.37).
    hard(l->h, "gpu-shader-cache", "no");
    if (hard_failed) return -1;
    // A small demuxer cache on the cores that play only local clips or nothing (the review of the 2-hour soak, D106):
    // mpv's default holds about 150 MiB ahead and 50 MiB behind per core, and with 4 sources at 720p looping the
    // process grew from 340 to about 875 MB in its first hour on the Pi. Sources 2 to N play clips from the media
    // folder only (D101: never a stream or a live input's pipe), and the text core plays nothing. Source 1's two
    // layers keep mpv's own: they play streams and NDI, and the player sets their cache itself (Player.PIPE_DEFAULTS).
    if (is_text || index >= LAYERS) {
        set(l->h, "demuxer-max-bytes", SMALL_CACHE);
        set(l->h, "demuxer-max-back-bytes", SMALL_BACK);
    }
    // libmpv loads every graphics interop for hardware decoding it finds when it starts, among them NVIDIA's CUDA one, which
    // prints a bare "Cannot load libcuda.so.1" to stderr three times on a node with no NVIDIA card (J-135). This program
    // only ever asks for copy variants (D124: the render context has no display to import frames from), and a copy needs no
    // interop, so none is loaded.
    set(l->h, "gpu-hwdec-interop", "no");
    if (is_text) {
        // plays nothing: only its on-screen layer, over a clear background
        set(l->h, "ao", "null");
        set(l->h, "aid", "no");
        // a clear background: mpv 0.38 on calls the colour background-color; 0.37 (Ubuntu 24.04) calls it background
        if (mpv_set_option_string(l->h, "background-color", "#00000000") < 0) set(l->h, "background", "#00000000");
        set(l->h, "osd-bar", "no");
        // The text core plays nothing, so its window (and with it the on-screen layer) is made only when the core
        // first goes idle, a moment after mpv_initialize; mpv before 0.41 (the Pi's 0.40, Ubuntu 24.04's 0.37) never
        // acts on a force-window turned on later while idle. Turned on after the render context, the text layer
        // worked only when the core happened to go idle after that: in about 1 start in 30 it had no window at all
        // and drew no text and no overlay for the life of the process (CI, 2026-10-21). So here the render context
        // is made first and the window is wanted from the start (gpu-shader-cache=no above keeps it off the disk).
        set(l->h, "force-window", "yes");
        if (layer_render_context(l)) return -1;
    } else {
        set(l->h, "hwdec", c->hwdec);
        // Set before the core starts: mpv reads it when it opens a decoder. A fade's fifth decoder on a Pi 4 with 4
        // sources busy held every clip to 6 to 16 frames a second; without the filter they stay at 27 or more (D120).
        if (c->skip_deblock) set(l->h, "vd-lavc-skiploopfilter", "all");
        if (c->fast) {
            set(l->h, "profile", "fast");           // a Pi: mpv's cheap scalers, bilinear (no table of weights)
        } else {
            // mpv up to 0.41 leaves the padding of its scaler table uninitialised when a kernel has 6 taps (rows of 6
            // weights padded to 8; video/out/gpu/video.c, reinit_scaler), which the default lanczos of radius 3 has
            // when it scales up. A GPU that filters the table arithmetically (llvmpipe) then mixes that garbage into
            // the weights, and the picture is black or dim for the life of the process (D101's addendum). Fixed
            // upstream after 0.41 (mpv 72d43dc9c, issue #18540). Until the box's mpv is 0.42: every scaler is a
            // lanczos of radius 4, 8 taps up and 8 or more down, never 6 (mpv's sizes are 2, 4, 6, then multiples of
            // 4). Explicit, so it holds on 0.37 too, whose defaults differ; the socket cannot change them.
            set(l->h, "scale", "lanczos");
            set(l->h, "scale-radius", "4");
            set(l->h, "cscale", "lanczos");
            set(l->h, "cscale-radius", "4");
            set(l->h, "dscale", "lanczos");
            set(l->h, "dscale-radius", "4");
        }
        if (index >= LAYERS) {
            // sources 2 to N have no sound (D101): no track is chosen, so no sound output is ever opened, and the
            // socket may not set aid on them
            set(l->h, "aid", "no");
            set(l->h, "ao", "null");
        } else if (c->audio_device) {
            set(l->h, "audio-device", c->audio_device);
        }
    }
    if (mpv_initialize(l->h) < 0) return -1;
#ifdef NXLX_RENDER_TEST_HOOKS
    if (is_text) slow_start();
#endif
    if (!is_text) {
        // the layer's idleness, kept by its event thread, so the renderer's own state never waits on the core
        __atomic_store_n(&app.idle[index], 1, __ATOMIC_RELEASE);
        mpv_observe_property(l->h, 0, "idle-active", MPV_FORMAT_FLAG);
        mpv_observe_property(l->h, 0, "pause", MPV_FORMAT_FLAG);     // an effect's clock (D106)
    }
    if (!is_text) {
        if (layer_render_context(l)) return -1;
        mpv_set_property_string(l->h, "force-window", "yes");
    }
    if (target(l, w, h)) return -1;
    l->dirty = 1;
    if (pthread_create(&l->events, NULL, event_loop, l) == 0) l->have_events = 1;
    return 0;
}

static void layer_render(Layer *l)
{
    int flip = 0, block = 0;
    mpv_opengl_fbo fbo = { .fbo = (int)l->fbo, .w = l->w, .h = l->h_, .internal_format = GL_RGBA8 };
    mpv_render_param rp[] = { { MPV_RENDER_PARAM_OPENGL_FBO, &fbo }, { MPV_RENDER_PARAM_FLIP_Y, &flip },
                              { MPV_RENDER_PARAM_BLOCK_FOR_TARGET_TIME, &block }, { 0 } };
    render_last_fence = NULL;
    last_call_delete = 0;
    int r = mpv_render_context_render(l->rc, rp);
#ifdef NXLX_RENDER_TEST_HOOKS
    // Tests only: a draw of a video layer that leaves the middle of its picture black is counted (mctl-test-blank), so a
    // test with a clip that has no black there sees a blank picture even when it is on the screen for one flip.
    if (r >= 0 && l->index >= 0 && l->index < LAYERS) {
        unsigned char px[8 * 8 * 4];
        glBindFramebuffer(GL_FRAMEBUFFER, l->fbo);
        glReadPixels(l->w / 2 - 4, l->h_ / 2 - 4, 8, 8, GL_RGBA, GL_UNSIGNED_BYTE, px);
        int lit = 0;
        for (int k = 0; k < 8 * 8; k++) lit |= px[k * 4] > 8 || px[k * 4 + 1] > 8 || px[k * 4 + 2] > 8;
        if (!lit) __atomic_add_fetch(&app.blank_draws, 1, __ATOMIC_RELAXED);
    }
#endif
    // the frame's fence mpv will never delete (see count_fence_sync)
    if (r >= 0 && render_last_fence && !render_last_after_delete && real_delete_sync) {
        real_delete_sync(render_last_fence);
        app.fences--;
        app.fences_freed++;
    }
    render_last_fence = NULL;
}

// Takes the frame a layer that is not drawn has handed over, without drawing it. libmpv's video output waits up to 0.2 s
// for each frame it hands over to be taken, and up to 0.2 s more for the swap after it, and a set_property that is
// answered by that core waits behind it. A changed brightness makes such a frame on every layer, so with one that nobody
// took (the back layer, an idle source) every step of a fade took 0.2 s (J-224). libmpv keeps the frame as its current
// one: the layer stays dirty, and is drawn with it as soon as it is on the screen.
static void layer_skip(Layer *l)
{
    int skip = 1, block = 0;
    mpv_render_param rp[] = { { MPV_RENDER_PARAM_SKIP_RENDERING, &skip }, { MPV_RENDER_PARAM_BLOCK_FOR_TARGET_TIME, &block }, { 0 } };
    mpv_render_context_render(l->rc, rp);
    mpv_render_context_report_swap(l->rc);
}

static void layer_close(Layer *l)
{
    // the event thread lets go of the handle first: it must never wait on one that is gone
    events_stop = 1;
    if (l->have_events) {
        mpv_wakeup(l->h);
        pthread_join(l->events, NULL);
        l->have_events = 0;
    }
    if (l->rc) mpv_render_context_free(l->rc);
    l->rc = NULL;
    if (l->h) mpv_terminate_destroy(l->h);
    l->h = NULL;
    if (l->fbo) glDeleteFramebuffers(1, &l->fbo);
    if (l->tex) glDeleteTextures(1, &l->tex);
}

/* ---- the passes ----------------------------------------------------------------------------------------------------- */
static const char *VS_PLAIN =
    "#version 300 es\n"
    "in vec2 mctl_vert;\n"
    "out vec2 mctl_pos;\n"
    "void main() { mctl_pos = vec2(mctl_vert.x * 0.5 + 0.5, 0.5 - mctl_vert.y * 0.5); gl_Position = vec4(mctl_vert, 0.0, 1.0); }\n";
static const char *FS_SCALE =
    "#version 300 es\n"
    "precision mediump float;\n"
    "in vec2 mctl_pos;\n"
    "out vec4 mctl_out;\n"
    "uniform sampler2D tex;\n"
    "uniform float mctl_level;\n"         /* source 1's level while a program of the renderer's is on (D106), else 0 */
    "void main() { mctl_out = vec4(clamp(texture(tex, mctl_pos).rgb + mctl_level, 0.0, 1.0), 1.0); }\n";
// the text layer is premultiplied (mpv draws its on-screen layer that way): laid over with ONE, ONE_MINUS_SRC_ALPHA
static const char *FS_OVER =
    "#version 300 es\n"
    "precision mediump float;\n"
    "in vec2 mctl_pos;\n"
    "out vec4 mctl_out;\n"
    "uniform sampler2D tex;\n"
    "void main() { mctl_out = texture(tex, mctl_pos); }\n";

// The compositor (D98): the two video layers mixed by real opacity, texel for texel at the internal size, into a
// texture laid out as a layer's is, so the final pass reads it as it reads a layer.
static const char *VS_SAME =
    "#version 300 es\n"
    "in vec2 mctl_vert;\n"
    "out vec2 mctl_pos;\n"
    "void main() { mctl_pos = mctl_vert * 0.5 + 0.5; gl_Position = vec4(mctl_vert, 0.0, 1.0); }\n";
// The mixing stage (D101): a layer laid over a base by the layer's opacity and blend. The crossfade of D98 is this
// stage with the incoming layer's opacity moved by the clock (0 to 1 over the fade's seconds) over the outgoing one;
// a manual A/B crossfader is the same stage with the opacity set from outside. Blend 0 is normal (an alpha mix);
// the others are a line each here when they come.
static const char *FS_MIX =
    "#version 300 es\n"
    "precision mediump float;\n"
    "in vec2 mctl_pos;\n"
    "out vec4 mctl_out;\n"
    "uniform sampler2D outgoing;\n"
    "uniform sampler2D incoming;\n"
    "uniform float share;\n"
    "uniform int blend;\n"
    "void main() {\n"
    "  vec3 base = texture(outgoing, mctl_pos).rgb, layer = texture(incoming, mctl_pos).rgb;\n"
    "  vec3 c = layer;\n"                  /* blend 0, normal; e.g. add: if (blend == 1) c = min(base + layer, 1.0) */
    "  mctl_out = vec4(mix(base, c, share), 1.0);\n"
    "}\n";
// A wipe or a slide (D111): one layer's part of the picture, read where it lies now (`shift`, in parts of the picture).
static const char *VS_MOVE =
    "#version 300 es\n"
    "in vec2 mctl_vert;\n"
    "out vec2 mctl_pos;\n"
    "uniform vec2 shift;\n"
    "void main() { mctl_pos = mctl_vert * 0.5 + 0.5 + shift; gl_Position = vec4(mctl_vert, 0.0, 1.0); }\n";
static const char *FS_MOVE =
    "#version 300 es\n"
    "precision mediump float;\n"
    "in highp vec2 mctl_pos;\n"            /* highp: a moving picture must land on its texels, whatever the GPU's mediump is */
    "out vec4 mctl_out;\n"
    "uniform sampler2D tex;\n"
    "void main() { mctl_out = vec4(texture(tex, mctl_pos).rgb, 1.0); }\n";

static GLuint vbo, vao, p_scale, p_over, p_mix, p_move;
static GLint loc_share, loc_blend, loc_scale_level, loc_shift;
static GLuint mix_tex, mix_fbo;
static HookGL hook_gl;
static int have_hook;

static void quad(void)
{
    glBindVertexArray(vao);
    glDrawArrays(GL_TRIANGLE_STRIP, 0, 4);
    glBindVertexArray(0);
}

static void reset_gl(void);
void gl_reset(void) { reset_gl(); }
void gl_quad(void) { quad(); }

static void reset_gl(void)
{
    glDisable(GL_BLEND);
    glDisable(GL_SCISSOR_TEST);
    glDisable(GL_DEPTH_TEST);
    glDisable(GL_STENCIL_TEST);
    glDisable(GL_CULL_FACE);
    glColorMask(1, 1, 1, 1);
    glPixelStorei(GL_UNPACK_ALIGNMENT, 4);
    glPixelStorei(GL_PACK_ALIGNMENT, 4);
    glUseProgram(0);
    glActiveTexture(GL_TEXTURE0);
}

static void take_hook(void)
{
    pthread_mutex_lock(&app.lock);
    if (!app.hook_pending) { pthread_mutex_unlock(&app.lock); return; }
    Hook *h = app.hook_next;
    app.hook_next = NULL;
    pthread_mutex_unlock(&app.lock);
    char state[sizeof app.hook_state] = "off";
    if (have_hook) hookgl_free(&hook_gl);
    have_hook = 0;
    if (h) {
        char err[150] = "";
        if (hookgl_build(h, &hook_gl, err, sizeof err) == 0) {
            have_hook = 1;
            snprintf(state, sizeof state, "on");
        } else {
            snprintf(state, sizeof state, "failed: %s", err);
            LOG("the mapping is not drawn: %s", err);
        }
        hook_free(h);
    }
    pthread_mutex_lock(&app.lock);
    memcpy(app.hook_state, state, sizeof state);
    app.hook_pending = 0;
    pthread_cond_broadcast(&app.cond);
    pthread_mutex_unlock(&app.lock);
}

// One mix of the outgoing and the incoming picture at `share` (0: all outgoing, 1: all incoming), at the inside size.
// A picture is a layer's texture, or its generator's when the layer has one (D130).
static void mix_pass(GLuint outgoing, GLuint incoming, float share, int blend)
{
    reset_gl();
    glBindFramebuffer(GL_FRAMEBUFFER, mix_fbo);
    glViewport(0, 0, app.in_w, app.in_h);
    glActiveTexture(GL_TEXTURE0);
    glBindTexture(GL_TEXTURE_2D, outgoing);
    glActiveTexture(GL_TEXTURE1);
    glBindTexture(GL_TEXTURE_2D, incoming);
    glUseProgram(p_mix);
    glUniform1f(loc_share, share);
    glUniform1i(loc_blend, blend);
    quad();
    glActiveTexture(GL_TEXTURE1);
    glBindTexture(GL_TEXTURE_2D, 0);
    glActiveTexture(GL_TEXTURE0);
}

// One moment of a wipe or a slide at `share` (0: all outgoing, 1: all incoming), at the inside size. The edge lies
// where the panel's still had it (transitions.Move.gone): that share of the columns or rows, rounded, no softness. Two
// scissored draws, one from each layer, so a pixel reads one texture where the mix reads two; the texture's last
// picture need not be read in first, so that is said (the same saving as the final pass's, D106 and D108).
static void move_pass(const Move *m, GLuint outgoing, GLuint incoming, float share)
{
    static const GLenum colour = GL_COLOR_ATTACHMENT0;
    int size = m->axis ? app.in_h : app.in_w;
    int n = (int)lround(share * size), edge = m->low ? n : size - n;
    float shift = m->shift ? (float)(m->low ? -n : n) / (float)size : 0.0f;
    reset_gl();
    glBindFramebuffer(GL_FRAMEBUFFER, mix_fbo);
    glInvalidateFramebuffer(GL_FRAMEBUFFER, 1, &colour);
    glViewport(0, 0, app.in_w, app.in_h);
    glEnable(GL_SCISSOR_TEST);
    glUseProgram(p_move);
    for (int side = 0; side < 2; side++) {                  // 0: from column or row 0 to the edge; 1: the rest
        int from = side ? edge : 0, to = side ? size : edge, in = side == (m->low ? 0 : 1);
        if (to <= from) continue;
        if (m->axis) glScissor(0, from, app.in_w, to - from);
        else glScissor(from, 0, to - from, app.in_h);
        glBindTexture(GL_TEXTURE_2D, in ? incoming : outgoing);
        glUniform2f(loc_shift, in || m->axis ? 0.0f : shift, in || !m->axis ? 0.0f : shift);
        quad();
    }
    glDisable(GL_SCISSOR_TEST);
}

static float frame_opacity[MAX_LAYERS];
static float frame_level[MAX_SOURCES];     // each source's level while it has a program on (D106), else 0
static GLuint source_tex[MAX_LAYERS];      // each source k > 1's picture after its programs (D106), this frame
static int idle_drawn[MAX_LAYERS];         // render thread: source k's empty picture is drawn since it went idle     // each source's opacity for this frame (one look under app.lock)

// The final pass into `target`, at w x h in its top left corner (GL's origin is the bottom left, so the corner starts at
// row `target_h` - h). The size is only the viewport: every uniform below keeps the output's real size, because HOOKED_size
// is the mapping's screen, and HOOKED_pos goes from 0 to 1 over the viewport at any size (D108).
static void final_pass(GLuint target, int target_h, int w, int h, GLuint picture, int text_on, float level)
{
    reset_gl();
    glBindFramebuffer(GL_FRAMEBUFFER, target);
    glViewport(0, target_h - h, w, h);
    // Both final passes (the plain scale and the mapping's shader) draw the whole target, so the clear changes no pixel;
    // it tells the GPU the old frame need not be loaded into the tiles first (measured on the Pi 4, 4 sources: 40.7 to 44.9 flips a second).
    // In a corner of the buffer (D108) a clear would fill the part the plane does not show: the same work is asked by
    // invalidating the buffer, and the pass still draws every pixel that goes out. Measured on the Pi 4, 4 sources and the
    // mapping, GPU busy: whole clear 69%, scissored clear 83%, invalidate 62%.
    glClearColor(0, 0, 0, 1);
    if (h == target_h) {
        glClear(GL_COLOR_BUFFER_BIT);
    } else {
        const GLenum what = target ? GL_COLOR_ATTACHMENT0 : GL_COLOR;
        glInvalidateFramebuffer(GL_FRAMEBUFFER, 1, &what);
    }
    glActiveTexture(GL_TEXTURE0);
    glBindTexture(GL_TEXTURE_2D, picture);
    if (have_hook) {
        glUseProgram(hook_gl.prog);
        glUniform1i(hook_gl.loc_raw, 0);
        glUniform1f(hook_gl.loc_level, level);
        glUniform2f(hook_gl.loc_size, (float)app.out_w, (float)app.out_h);
        glUniform2f(hook_gl.loc_pt, 1.0f / app.out_w, 1.0f / app.out_h);
        glUniform2f(hook_gl.loc_target, (float)app.out_w, (float)app.out_h);
        glUniform2f(hook_gl.loc_input, (float)app.in_w, (float)app.in_h);
        for (int i = 0; i < hook_gl.ntex; i++) {
            glActiveTexture(GL_TEXTURE1 + i);
            glBindTexture(GL_TEXTURE_2D, hook_gl.tex[i]);
            glUniform1i(hook_gl.tex_loc[i], 1 + i);
            glUniform2f(hook_gl.tex_size_loc[i], (float)hook_gl.tex_w[i], (float)hook_gl.tex_h[i]);
        }
        // the other sources (D101), after the file's textures: at most 1 + 8 + 7 units, GLES 3's 16. A source this
        // run does not have is read as source 1's picture (the panel never sends one; this keeps the pass whole).
        for (int i = 0; i < hook_gl.nsrc; i++) {
            int k = hook_gl.src[i];
            glActiveTexture(GL_TEXTURE1 + hook_gl.ntex + i);
            glBindTexture(GL_TEXTURE_2D, k <= app.nsources ? source_tex[k] : picture);
            glUniform1i(hook_gl.src_loc[i], 1 + hook_gl.ntex + i);
            glUniform1f(hook_gl.src_opacity_loc[i], k <= app.nsources ? frame_opacity[k] : 1.0f);
            glUniform1f(hook_gl.src_level_loc[i], k <= app.nsources ? frame_level[k - 1] : level);
        }
    } else {
        glUseProgram(p_scale);
        glUniform1f(loc_scale_level, level);
    }
    quad();
    // the graphics (D129): over the picture, after the mapping, under the text layer (the masks and the pairing codes stay on top)
    gfx_draw();
    if (text_on) {
        glActiveTexture(GL_TEXTURE0);
        glBindTexture(GL_TEXTURE_2D, text.tex);
        glUseProgram(p_over);
        glEnable(GL_BLEND);
        glBlendFunc(GL_ONE, GL_ONE_MINUS_SRC_ALPHA);
        quad();
        glDisable(GL_BLEND);
    }
}

// A framebuffer of the screen's size of its own, for a picture that must be the screen's whichever way the final pass draws.
static int screen_target(GLuint *tex, GLuint *fbo)
{
    glGenTextures(1, tex);
    glBindTexture(GL_TEXTURE_2D, *tex);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, app.out_w, app.out_h, 0, GL_RGBA, GL_UNSIGNED_BYTE, NULL);
    glGenFramebuffers(1, fbo);
    glBindFramebuffer(GL_FRAMEBUFFER, *fbo);
    glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, *tex, 0);
    return glCheckFramebufferStatus(GL_FRAMEBUFFER) == GL_FRAMEBUFFER_COMPLETE ? 0 : -1;
}

// The final picture as a PPM file (P6, top row first), never through a link. Always at the screen's size: while the
// final pass draws smaller (D108) the frame on its way out is a corner of the buffer, so the picture is drawn once more
// at the screen's size for the file.
static int write_capture(const char *path, int small, GLuint picture, int text_on, float level)
{
    size_t row = (size_t)app.out_w * 4;
    unsigned char *px = malloc(row * (size_t)app.out_h);
    if (!px) return -1;
    GLuint tex = 0, fbo = 0;
    if (small && screen_target(&tex, &fbo)) { free(px); return -1; }
    if (small) final_pass(fbo, app.out_h, app.out_w, app.out_h, picture, text_on, level);
    glBindFramebuffer(GL_FRAMEBUFFER, small ? fbo : out_target());
    glPixelStorei(GL_PACK_ALIGNMENT, 4);
    glReadPixels(0, 0, app.out_w, app.out_h, GL_RGBA, GL_UNSIGNED_BYTE, px);
    if (fbo) glDeleteFramebuffers(1, &fbo);
    if (tex) glDeleteTextures(1, &tex);
    int fd = open(path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0640);
    if (fd < 0) { LOG("capture: %s: %s", path, strerror(errno)); free(px); return -1; }
    FILE *f = fdopen(fd, "wb");
    if (!f) { close(fd); free(px); return -1; }
    fprintf(f, "P6\n%d %d\n255\n", app.out_w, app.out_h);
    unsigned char *rgb = malloc((size_t)app.out_w * 3);
    int ok = rgb != NULL;
    for (int y = app.out_h - 1; ok && y >= 0; y--) {
        const unsigned char *s = px + row * (size_t)y;
        for (int x = 0; x < app.out_w; x++) {
            rgb[x * 3] = s[x * 4];
            rgb[x * 3 + 1] = s[x * 4 + 1];
            rgb[x * 3 + 2] = s[x * 4 + 2];
        }
        ok = fwrite(rgb, 3, (size_t)app.out_w, f) == (size_t)app.out_w;
    }
    free(rgb);
    free(px);
    if (fclose(f)) ok = 0;
    return ok ? 0 : -1;
}

// A screenshot while a program of the renderer's is on (D106): libmpv's layer then holds only the generator's blank
// carrier, or a clip without its effect, so the picture is the renderer's own: source 1 as the programs left it, with
// the level, scaled to the screen's size with the text over it ("window", as mpv's window screenshot has the OSD) or
// at the inside size ("video"). This thread draws it and starts reading it into a pixel buffer; the next frame maps
// the buffer (by then the GPU has written it) and hands the pixels to the client's thread, which encodes them
// (ipc.c, native_screenshot). Nothing here waits for an encoder or a file (the review of #167).
// Kind 2 is the whole final picture at the screen's size, the mapping and the text in it, drawn once more into the
// readback's own framebuffer: a transition's still of the screen (mctl/transitions.py), whatever the final pass's size.
static struct { int serial, w, h; GLuint tex, fbo, pbo; } shot_read;      // a readback on its way (serial > 0)

static void shot_hand(int serial, unsigned char *rgba, int w, int h)
{
    pthread_mutex_lock(&app.lock);
    if (app.shot.serial == serial) {
        free(app.shot.rgba);
        app.shot.rgba = rgba;
        app.shot.w = w;
        app.shot.h = h;
        app.shot.done_serial = serial;
        rgba = NULL;
    }
    pthread_cond_broadcast(&app.cond);
    pthread_mutex_unlock(&app.lock);
    free(rgba);                         // asked for again meanwhile: this one is nobody's
}

static void shot_free(void)
{
    if (shot_read.pbo) glDeleteBuffers(1, &shot_read.pbo);
    if (shot_read.fbo) glDeleteFramebuffers(1, &shot_read.fbo);
    if (shot_read.tex) glDeleteTextures(1, &shot_read.tex);
    memset(&shot_read, 0, sizeof shot_read);
}

// The readback started a frame before: its pixels, mapped now.
static void shot_finish(void)
{
    if (!shot_read.serial) return;
    size_t n = (size_t)shot_read.w * (size_t)shot_read.h * 4;
    unsigned char *rgba = malloc(n);
    glBindBuffer(GL_PIXEL_PACK_BUFFER, shot_read.pbo);
    void *mapped = rgba ? glMapBufferRange(GL_PIXEL_PACK_BUFFER, 0, (GLsizeiptr)n, GL_MAP_READ_BIT) : NULL;
    if (mapped) {
        memcpy(rgba, mapped, n);
        glUnmapBuffer(GL_PIXEL_PACK_BUFFER);
    } else {
        free(rgba);
        rgba = NULL;
    }
    glBindBuffer(GL_PIXEL_PACK_BUFFER, 0);
    int serial = shot_read.serial, w = shot_read.w, h = shot_read.h;
    shot_free();
    shot_hand(serial, rgba, w, h);
}

static void native_shot(GLuint picture, int text_on, float level)
{
    pthread_mutex_lock(&app.lock);
    int kind = app.shot.kind, serial = app.shot.serial;
    pthread_mutex_unlock(&app.lock);
    if (shot_read.serial == serial || app.shot.done_serial == serial) return;      // on its way, or handed over
    shot_free();
    int w = kind ? app.out_w : app.in_w, h = kind ? app.out_h : app.in_h;
    GLuint tex = 0, fbo = 0;
    if (kind == 2) {
        if (screen_target(&tex, &fbo)) goto done;
        final_pass(fbo, h, w, h, picture, text_on, level);
        goto read;
    }
    glGenTextures(1, &tex);
    glBindTexture(GL_TEXTURE_2D, tex);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, w, h, 0, GL_RGBA, GL_UNSIGNED_BYTE, NULL);
    glGenFramebuffers(1, &fbo);
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, tex, 0);
    if (glCheckFramebufferStatus(GL_FRAMEBUFFER) != GL_FRAMEBUFFER_COMPLETE) goto done;
    reset_gl();
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glViewport(0, 0, w, h);
    glActiveTexture(GL_TEXTURE0);
    glBindTexture(GL_TEXTURE_2D, picture);
    glUseProgram(p_scale);
    glUniform1f(loc_scale_level, level);
    quad();
    if (kind && text_on) {
        glBindTexture(GL_TEXTURE_2D, text.tex);
        glUseProgram(p_over);
        glEnable(GL_BLEND);
        glBlendFunc(GL_ONE, GL_ONE_MINUS_SRC_ALPHA);
        quad();
        glDisable(GL_BLEND);
    }
read:
    // the read goes into a pixel buffer and returns at once; the next frame maps it (shot_finish)
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    GLuint pbo = 0;
    glGenBuffers(1, &pbo);
    glBindBuffer(GL_PIXEL_PACK_BUFFER, pbo);
    glBufferData(GL_PIXEL_PACK_BUFFER, (GLsizeiptr)w * h * 4, NULL, GL_STREAM_READ);
    glPixelStorei(GL_PACK_ALIGNMENT, 4);
    glReadPixels(0, 0, w, h, GL_RGBA, GL_UNSIGNED_BYTE, 0);
    glBindBuffer(GL_PIXEL_PACK_BUFFER, 0);
    shot_read.serial = serial;
    shot_read.w = w;
    shot_read.h = h;
    shot_read.tex = tex;
    shot_read.fbo = fbo;
    shot_read.pbo = pbo;
    return;
done:
    if (fbo) glDeleteFramebuffers(1, &fbo);
    if (tex) glDeleteTextures(1, &tex);
    shot_hand(serial, NULL, w, h);
}

// The render thread (the one that calls this) asks for SCHED_RR at priority 1, once, before its loop. With four decoders
// busy it waited for a core and the turn's worst stage took 82 to 91 ms; at real-time priority no flip was longer than
// 2 vblanks (a scratch build on the Pi 4, 20 s windows). Only this thread: on Linux pid 0 is the calling thread, and
// RESET_ON_FORK keeps any thread or child it starts later at normal priority. It is allowed by the unit's
// LimitRTPRIO=1 (install/nxlx-player.service), no capability. Without that (a desktop, CI, an older unit) it is said
// once and the program runs as it always did; this never stops it from starting.
static void realtime_priority(void)
{
    struct sched_param sp = { .sched_priority = 1 };
    if (sched_setscheduler(0, SCHED_RR | SCHED_RESET_ON_FORK, &sp))
        LOG("the render thread stays at normal priority: %s", strerror(errno));
    else
        LOG("the render thread runs at real-time priority 1 (SCHED_RR)");
}

/* ---- main ---------------------------------------------------------------------------------------------------------- */
int main(int argc, char **argv)
{
    Cfg cfg;
    heap_setup();                       // first: before libmpv and its threads allocate anything
    if (parse_args(argc, argv, &cfg)) return 64;
    app.cfg = &cfg;
    app.pid = getpid();
    snprintf(app.hook_state, sizeof app.hook_state, "off");
    if (pipe2(app.wake_fd, O_CLOEXEC | O_NONBLOCK)) { LOG("pipe: %s", strerror(errno)); return 1; }
    struct sigaction sa = { .sa_handler = on_signal };
    sigaction(SIGTERM, &sa, NULL);
    sigaction(SIGINT, &sa, NULL);
    signal(SIGPIPE, SIG_IGN);

    char err[200] = "";
    int out_rc = out_open(&cfg, err, sizeof err);
    if (out_rc) { LOG("no output: %s", err); out_close(); return out_rc == OUT_NO_GPU ? EXIT_NO_GPU : 2; }
    // the internal size: `detail` lines at the output's shape (even numbers), never more than the output
    if (cfg.detail <= 0 || cfg.detail >= app.out_h) {
        app.in_w = app.out_w;
        app.in_h = app.out_h;
    } else {
        app.in_h = cfg.detail & ~1;
        app.in_w = ((int)lround((double)app.out_w * app.in_h / app.out_h)) & ~1;
    }
    if (cfg.headless_w > 0) app.screen_open = 1;
    if (cfg.final_mode == FINAL_720) app.final_want = FINAL_LINES;   // the size from the frame the scaler is known to work on (D108)

    static const float q[] = { -1, -1, 1, -1, -1, 1, 1, 1 };
    glGenVertexArrays(1, &vao);
    glBindVertexArray(vao);
    glGenBuffers(1, &vbo);
    glBindBuffer(GL_ARRAY_BUFFER, vbo);
    glBufferData(GL_ARRAY_BUFFER, sizeof q, q, GL_STATIC_DRAW);
    glEnableVertexAttribArray(0);
    glVertexAttribPointer(0, 2, GL_FLOAT, GL_FALSE, 0, 0);
    glBindVertexArray(0);
    p_scale = gl_program(VS_PLAIN, FS_SCALE, err, sizeof err);
    p_over = gl_program(VS_PLAIN, FS_OVER, err, sizeof err);
    p_mix = gl_program(VS_SAME, FS_MIX, err, sizeof err);
    p_move = gl_program(VS_MOVE, FS_MOVE, err, sizeof err);
    if (!p_scale || !p_over || !p_mix || !p_move) { LOG("%s", err); out_close(); return 2; }
    glUseProgram(p_scale);
    glUniform1i(glGetUniformLocation(p_scale, "tex"), 0);
    loc_scale_level = glGetUniformLocation(p_scale, "mctl_level");
    glUseProgram(p_over);
    glUniform1i(glGetUniformLocation(p_over, "tex"), 0);
    glUseProgram(p_mix);
    glUniform1i(glGetUniformLocation(p_mix, "outgoing"), 0);
    glUniform1i(glGetUniformLocation(p_mix, "incoming"), 1);
    loc_share = glGetUniformLocation(p_mix, "share");
    loc_blend = glGetUniformLocation(p_mix, "blend");
    glUseProgram(p_move);
    glUniform1i(glGetUniformLocation(p_move, "tex"), 0);
    loc_shift = glGetUniformLocation(p_move, "shift");
    Layer mixer = { 0 };
    if (target(&mixer, app.in_w, app.in_h)) { LOG("no texture for the crossfade"); out_close(); return 2; }
    mix_tex = mixer.tex;
    mix_fbo = mixer.fbo;
    app.fx_fps = cfg.fx_fps;
    fx_init();
    gfx_init();

    // Both video layers are started now; the second plays nothing until a crossfade loads it (an idle libmpv core
    // decodes nothing and is not drawn: its cost is its threads asleep and a few megabytes).
    // Sources 2 to N (D101) are started now too, each idle until something is loaded into it.
    app.nsources = cfg.sources;
    for (int i = 0; i < MAX_LAYERS; i++) { app.opacity[i] = 1.0f; app.blend[i] = BLEND_NORMAL; }
    int nlayers = LAYERS + app.nsources - 1, opened = 0;
    int bad = 0;
    for (int i = 0; i < nlayers && !bad; i++, opened++) bad = layer_open(&video[i], i, &cfg, app.in_w, app.in_h) != 0;
    if (bad || layer_open(&text, -1, &cfg, app.out_w, app.out_h)) {
        LOG("libmpv could not be started");
        layer_close(&text);
        for (int i = opened - 1; i >= 0; i--) layer_close(&video[i]);
        out_close();
        return 2;
    }
    for (int i = 0; i < nlayers; i++) app.layer[i] = video[i].h;
    app.front = 0;
    app.osd = text.h;
    if (ipc_open(cfg.socket_path, err, sizeof err)) {
        LOG("%s", err);
        layer_close(&text);
        for (int i = nlayers - 1; i >= 0; i--) layer_close(&video[i]);
        out_close();
        return 2;
    }
    heap_trim_start();
    pthread_t ipc;
    if (pthread_create(&ipc, NULL, ipc_thread, NULL)) { LOG("no socket thread"); return 2; }
    LOG("drawing %dx%d inside, %dx%d at %.2f Hz out, %d source%s, hwdec %s, socket %s", app.in_w, app.in_h, app.out_w, app.out_h,
        app.out_hz, app.nsources, app.nsources == 1 ? "" : "s", cfg.hwdec, cfg.socket_path);

    // A picture goes out at every vblank, whether or not the clip has a new frame: the compositor runs at the output's
    // rate (shaders, crossfades and overlays move between a clip's frames). out_present queues this flip and returns
    // once the one before it is done, so the next picture is drawn while this flip is pending, and the loop turns
    // once a vblank. In a turn the video layer converts at most one clip frame; with none new, its last one is used.
    //
    // A crossfade (D98) is drawn here, once a vblank: the socket's thread has loaded the incoming clip into the idle
    // layer and made it the front; this loop waits for that clip's first frame (FADE_WAITING, the outgoing picture
    // alone), then mixes the two by the clock (FADE_RUNNING: the incoming share goes from 0 to 1 in a straight line
    // over the fade's seconds, as D71's still was made more transparent in a straight line), and at the end stops
    // the outgoing layer, which is idle and costs nothing again. Each layer converts at most one clip frame a turn.
    // A wipe or a slide (D111) is all of that with one difference: the picture of a turn is cut along an edge where
    // the share lies, not mixed.
    realtime_priority();
    int failed = 0, text_was = 0, was_front = 0;
    long presented = 0;
    while (!g_signal) {
        pthread_mutex_lock(&app.lock);
        int quit = app.quit, cap = app.capture_serial != app.capture_done_serial;
        int text_on = app.overlays != 0 || app.osd_ass != 0 || now_s() < app.text_until;
        // one look at the whole fade: the layer, the phase and its clock are never from two different crossfades
        int fi = app.front, phase = app.fade.phase, base = app.fade.base_starts;
        double asked = app.fade.asked, t0 = app.fade.t0, len = app.fade.seconds;
        const Move *move = app.fade.move;
        int into_program = app.fade.program;        // the incoming layer's picture is a generator (mctl-fade-to-program)
        memcpy(frame_opacity, app.opacity, sizeof frame_opacity);     // the sources' mix, read once for this frame
        // each source's level: while it has a program on, or while its layers still have brightness 0 (ipc.c, level_sync)
        for (int s = 0; s < MAX_SOURCES; s++)
            frame_level[s] = app.native[s] || app.level_native[s] ? (float)(app.level[s] / 100.0) : 0.0f;
        float level = frame_level[0];
        int shot = app.shot.serial != app.shot.done_serial;
        pthread_mutex_unlock(&app.lock);
        if (quit) break;
        if (app.hook_pending) take_hook();
        fx_take();
        gfx_take();
        Layer *front = &video[fi], *back = &video[1 - fi];
        int fresh = 0;                                      // source 1's picture is new this frame (D106)
        int handed[MAX_LAYERS] = { 0 };                     // the layer has a frame for us this turn: drawn below, or skipped
#ifdef NXLX_RENDER_TEST_HOOKS
        send_held_stop(phase);
#endif
        if (fi != was_front) { front->dirty = 1; was_front = fi; fresh = 1; }
        for (int i = 0; i < nlayers; i++) {
            // every layer's update is taken at every turn (libmpv asks for that), whether or not it is drawn
            uint64_t uv = mpv_render_context_update(video[i].rc);
            if (uv & MPV_RENDER_UPDATE_FRAME) video[i].dirty = handed[i] = 1;
            int vc = __atomic_load_n(&video[i].changed, __ATOMIC_ACQUIRE);
            if (vc != video[i].seen) { video[i].seen = vc; video[i].dirty = 1; }
        }
        uint64_t ut = mpv_render_context_update(text.rc);
        if (ut & MPV_RENDER_UPDATE_FRAME) text.dirty = 1;
        if (text_on && !text_was) text.dirty = 1;          // never a stale text for a frame
        double now = now_s();
        // Source 1's layers each have a picture of their own: a generator's (D130), when the layer has one, else libmpv's.
        // The front layer's generator is drawn first, before the fade's clock is looked at: a fade into a program starts
        // its clock at that generator's first drawn frame, as a fade into a clip starts at the clip's first frame.
        GLuint front_pic = front->tex, back_pic = back->tex;
        int ran = 0;
        GLuint gt = fx_layer_picture(fi, now, &ran);
        if (gt) front_pic = gt;
        if (ran) fresh = 1;
        if (phase == FADE_WAITING) {
            int restarted = __atomic_load_n(&app.restart_of[fi], __ATOMIC_ACQUIRE) > base;
            int failed_load = __atomic_load_n(&app.failed_of[fi], __ATOMIC_ACQUIRE) > base;
            if (into_program) {
                // the layer under the program has no clip: its events say nothing about the fade
                restarted = fx_layer_started(fi);
                failed_load = 0;
            }
            if (restarted || failed_load || now - asked > FADE_FIRST_FRAME) {
                // the incoming clip's first frame is ready (it is drawn below, in this turn), its load failed (the
                // fade goes on to its empty picture, as a cut to it would), or it never came in time (as D71 did)
                pthread_mutex_lock(&app.lock);
                if (app.fade.phase == FADE_WAITING && app.front == fi) {
                    app.fade.phase = phase = FADE_RUNNING;
                    app.fade.t0 = t0 = now;
                }
                pthread_mutex_unlock(&app.lock);
                front->dirty = 1;
            }
        }
        if (front->dirty) {
            reset_gl();
            layer_render(front);
            front->dirty = 0;
            fresh = 1;
            app.drawn++;
            __atomic_add_fetch(&app.layer_drawn[fi], 1, __ATOMIC_RELAXED);
        }
        if (phase != FADE_OFF && back->dirty) {
            reset_gl();
            layer_render(back);
            back->dirty = 0;
            fresh = 1;
            app.back_drawn++;
            __atomic_add_fetch(&app.layer_drawn[1 - fi], 1, __ATOMIC_RELAXED);
        } else if (handed[1 - fi]) {
            layer_skip(back);
        }
        // Sources 2 to N (D101): each converts at most one clip frame a turn, and only a new one. An idle source
        // has none (it is drawn once more as it goes idle, which gives its empty picture), so it costs nothing.
        // An idle source is drawn once (its empty picture) and then not again until it plays: a core's start and
        // stop send more than one event that asks for a new picture (CI's llvmpipe drew an idle source three times,
        // the review of #153). What asked stays asked (dirty), so a clip's first frame that comes before its
        // idle-active is seen to fall is drawn as soon as it is.
        for (int i = LAYERS; i < nlayers; i++) {
            int idle = __atomic_load_n(&app.idle[i], __ATOMIC_ACQUIRE), drew = 0;
            if (!idle) idle_drawn[i] = 0;
            if (video[i].dirty && !(idle && idle_drawn[i])) {
                reset_gl();
                layer_render(&video[i]);
                video[i].dirty = 0;
                if (idle) idle_drawn[i] = 1;
                __atomic_add_fetch(&app.layer_drawn[i], 1, __ATOMIC_RELAXED);
                drew = 1;
            } else if (handed[i]) {
                layer_skip(&video[i]);
            }
            // the source's own programs (D106): its effects over its clip. An idle source shows its black and runs
            // none of them (an invert over black would light its surface white: the review of #168)
            // A generator in slot 0 is the source's picture (D106 step d): its clip layer is idle under it
            source_tex[i] = idle && !fx_has_generator(i - 1) ? video[i].tex
                                 : fx_source(i - 1, video[i].tex, drew, __atomic_load_n(&app.paused[i], __ATOMIC_ACQUIRE), now_s());
        }
        if (text_on && text.dirty) {
            reset_gl();
            layer_render(&text);
            text.dirty = 0;
        }
        text_was = text_on;
        // The outgoing layer's generator goes on drawing for as long as the fade lasts; it is taken off at its end.
        if (phase != FADE_OFF) {
            gt = fx_layer_picture(1 - fi, now, &ran);
            if (gt) back_pic = gt;
            if (ran) fresh = 1;
        }
        int ended = 0;
        GLuint picture = front_pic;
        if (phase != FADE_OFF) {
            float share = 0.0f;
            if (phase == FADE_RUNNING) {
                double p = len > 0 ? (now - t0) / len : 1.0;
                share = (float)(p < 0 ? 0 : p > 1 ? 1 : p);
            }
            if (share >= 1.0f) {
                // the end: the incoming layer alone from this picture on; the outgoing one is stopped (async: this
                // thread never waits on libmpv, which may be waiting on it). Under the lock, so the socket's thread,
                // which loads the next crossfade into this layer only once the fade is off, finds the stop counted
                // and waits for its reply (ipc.c, wait_for_stop).
                pthread_mutex_lock(&app.lock);
                if (app.fade.phase != FADE_OFF && app.front == fi) {
                    app.fade.phase = FADE_OFF;
                    app.fade.progress = 1.0;
                    app.fades_done++;
                    stop_outgoing(back->h, 1 - fi);
                    ended = 1;
                }
                pthread_mutex_unlock(&app.lock);
            } else {
                // A new crossfade may have begun since the look above (the socket's thread made the other layer the
                // front): then this turn's front is that fade's outgoing layer, which is what its first picture
                // shows, and nothing of the old fade is mixed or written.
                pthread_mutex_lock(&app.lock);
                int same = app.front == fi && app.fade.phase != FADE_OFF;
                if (same) {
                    app.fade.progress = share;
                    if (share > 0.0f) app.fade.steps++;
                }
                pthread_mutex_unlock(&app.lock);
                if (!same) {
                    picture = front_pic;
                } else if (share <= 0.0f) {
                    picture = back_pic;         // waiting for the incoming clip: the outgoing picture, with no mix
                } else {
                    if (move) move_pass(move, back_pic, front_pic, share);  // the edge where the clock says
                    else mix_pass(back_pic, front_pic, share, BLEND_NORMAL);    // the incoming layer at the clock's opacity
                    picture = mix_tex;
                    fresh = 1;
                }
            }
        }
        // the renderer's own programs on source 1 (D106): a generator in place of the picture, an effect over it
        // source 1 with nothing to show (its clip ended, a Stop) runs no effect over black either, unless a
        // generator is its picture (the carrier plays under it)
        if (!(__atomic_load_n(&app.idle[fi], __ATOMIC_ACQUIRE) && phase == FADE_OFF && !fx_layer_has_generator(fi)))
            picture = fx_source(0, picture, fresh, __atomic_load_n(&app.paused[fi], __ATOMIC_ACQUIRE), now);
        // The fade ended in this turn: the outgoing layer's generator goes with its clip (its GL objects are freed here, on
        // this thread, after its last picture was mixed). Its picture is not read again: the mix has been drawn.
        if (ended) fx_layer_end(1 - fi);
        gfx_frame(now_s());                                 // the graphics' look for this frame (D129)
        int draw_w, draw_h;
        out_draw_size(&draw_w, &draw_h);                    // this frame's size, whole: it goes out with the plane's for it (D108)
        final_pass(out_target(), app.out_h, draw_w, draw_h, picture, text_on, level);
        shot_finish();                                      // a readback started a frame ago (D106)
        if (shot) native_shot(picture, text_on, level);
        if (cap) {
            pthread_mutex_lock(&app.lock);
            char *path = app.capture_path ? strdup(app.capture_path) : NULL;
            int serial = app.capture_serial, raw = app.capture_buffer;
            app.capture_buffer = 0;
            pthread_mutex_unlock(&app.lock);
            int r = path ? write_capture(path, draw_h != app.out_h && !raw, picture, text_on, level) : -1;
            free(path);
            pthread_mutex_lock(&app.lock);
            app.capture_result = r;
            app.capture_done_serial = serial;
            pthread_cond_broadcast(&app.cond);
            pthread_mutex_unlock(&app.lock);
        }
        {   // the programs' passes a second, over about a second (D106: for the panel and the guard of step e)
            static double rate_t0;
            static long rate_n0;
            double t = now_s();
            if (t - rate_t0 >= 1.0) {
                long nn = __atomic_load_n(&app.fx_passes, __ATOMIC_RELAXED);
                pthread_mutex_lock(&app.lock);
                app.fx_passes_rate = rate_t0 > 0 ? (nn - rate_n0) / (t - rate_t0) : 0;
                pthread_mutex_unlock(&app.lock);
                rate_t0 = t;
                rate_n0 = nn;
            }
        }
        if (out_present()) { failed = 1; break; }
        mpv_render_context_report_swap(front->rc);
        if (phase != FADE_OFF) mpv_render_context_report_swap(back->rc);
        for (int i = LAYERS; i < nlayers; i++)
            if (!__atomic_load_n(&app.idle[i], __ATOMIC_ACQUIRE)) mpv_render_context_report_swap(video[i].rc);
        if (text_on) mpv_render_context_report_swap(text.rc);
        presented++;
        if (cfg.frames > 0 && presented >= cfg.frames) break;
        out_wait(0);                                        // the wake pipe and the screen's events; never a sleep
    }
    pthread_mutex_lock(&app.lock);
    app.quit = 1;
    pthread_cond_broadcast(&app.cond);
    pthread_mutex_unlock(&app.lock);
    // The socket's threads end at once, but one may be inside libmpv waiting for this thread (a screenshot of the
    // window is done on the render thread): libmpv's queue for it is still served until they have all ended.
    double until = now_s() + 5.0;
    while (!ipc_finished() && now_s() < until) {
        for (int i = 0; i < nlayers; i++) mpv_render_context_update(video[i].rc);
        mpv_render_context_update(text.rc);
        struct timespec ts = { 0, 10 * 1000 * 1000 };
        nanosleep(&ts, NULL);
    }
    if (!ipc_finished()) {
        // never free libmpv under a thread that is still in it: the screen is given back and the process ends
        LOG("the socket's threads did not end within 5 seconds; ending at once");
        out_close();
        _exit(failed ? 3 : 4);
    }
    pthread_join(ipc, NULL);
    ipc_close();
    heap_trim_end();
    if (have_hook) hookgl_free(&hook_gl);
    fx_free_all();
    gfx_free_all();
    shot_free();
    layer_close(&text);
    for (int i = nlayers - 1; i >= 0; i--) layer_close(&video[i]);
    glDeleteFramebuffers(1, &mix_fbo);
    glDeleteTextures(1, &mix_tex);
    out_close();
    LOG("ended: %ld flips, %ld video frames drawn (%ld on the second layer), %ld vblanks missed, %ld crossfades (%ld cut short), "
        "%ld of libmpv's fences deleted%s", app.flips, app.drawn, app.back_drawn, app.missed, app.fades, app.fades_cut,
        app.fences_freed, failed ? ", the screen failed" : "");
    return failed ? 3 : app.exit_code;
}
