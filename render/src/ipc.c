// SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//
// The control socket: mpv's JSON IPC protocol, a fixed subset (project-log/DECISIONS.md, D95). One JSON object a
// line, {"command": [...], "request_id": n}, answered {"request_id": n, "error": "success", "data": ...}. Anything
// outside the subset is answered with mpv's own words ("invalid parameter", "property not found"), so the panel's
// code treats it as it treats mpv refusing something. Phase 2 (D98) adds one command, mctl-crossfade (below), and
// every other command speaks to the video layer on the screen, so the panel still sees one player. Sources (D101) add
// mctl-source, which speaks to source 2 to N on a short list of its own, and the property mctl-sources; every other
// command and property still means source 1.
//
// The socket is reachable by the panel's group only (0660, as mpv's is made by the player's service). Still every
// line is bounded, every command and every name that may be set is on a fixed list, and nothing here can run a
// program, load a script or set an option the box does not use.
//
// Each client has a thread of its own (at most MAX_CLIENTS at once), as each of mpv's IPC clients has: a command
// may wait (a screenshot, a shader the render thread builds, libmpv itself), and a client that does not read its
// answers is waited on for SEND_SECONDS at most, then dropped. Neither holds up any other client, and none of it
// holds up the render thread. One thread for all, as before, let one slow client stop every other: on the first
// Pi run the listen queue filled and the panel's plays answered 503 (2026-10-18).
#define _GNU_SOURCE
#include "mctl.h"
#include "json.h"
#ifdef __GLIBC__
#include <malloc.h>
#endif

#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <time.h>
#include <unistd.h>

#define MAX_LINE (64 * 1024)
#define MAX_CLIENTS 32                  // at once; one more is closed at once (it hears nothing, as from a busy mpv)
#define BACKLOG 64
#define SEND_SECONDS 2                  // a client that has not taken an answer in this long is dropped
#define IDLE_SECONDS 30.0               // a client that has sent nothing in this long is dropped (nothing comes unasked)
#define CLIENT_STACK (512 * 1024)

static int listen_fd = -1;
static const char *sock_path;

typedef struct {
    int fd;                             // -1: a free slot
    pthread_t th;
    int finished;                       // set by its thread as it ends (atomics: the acceptor reads it)
} Client;

static Client clients[MAX_CLIENTS];
static int ipc_done;                    // the acceptor has ended and every client thread with it
static __thread int t_send_failed;      // this client's thread: an answer could not be sent; the client goes

int ipc_open(const char *path, char *err, size_t n)
{
    struct sockaddr_un sa = { .sun_family = AF_UNIX };
    if (strlen(path) >= sizeof sa.sun_path) { snprintf(err, n, "the socket's path is too long"); return -1; }
    strcpy(sa.sun_path, path);
    struct stat st;
    if (lstat(path, &st) == 0) {
        // an old socket of ours is replaced; anything else at that name is not ours to remove
        if (!S_ISSOCK(st.st_mode)) { snprintf(err, n, "something that is not a socket is at %s", path); return -1; }
        unlink(path);
    }
    listen_fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC | SOCK_NONBLOCK, 0);
    if (listen_fd < 0) { snprintf(err, n, "socket: %s", strerror(errno)); return -1; }
    if (bind(listen_fd, (struct sockaddr *)&sa, sizeof sa) || listen(listen_fd, BACKLOG)) {
        snprintf(err, n, "cannot listen on %s: %s", path, strerror(errno));
        close(listen_fd);
        listen_fd = -1;
        return -1;
    }
    // the panel (group nxlx-svc) must reach it; nobody else
    if (chmod(path, 0660)) LOG("could not open the socket to the group: %s", strerror(errno));
    sock_path = path;
    for (int i = 0; i < MAX_CLIENTS; i++) clients[i].fd = -1;
    return 0;
}

int ipc_finished(void) { return __atomic_load_n(&ipc_done, __ATOMIC_ACQUIRE); }

void ipc_close(void)
{
    // after ipc_thread has returned: every client's thread has ended and its socket is closed
    if (listen_fd >= 0) {
        close(listen_fd);
        listen_fd = -1;
        if (sock_path) unlink(sock_path);
    }
}

/* ---- the lists ---------------------------------------------------------------------------------------------------- */
// Names the panel may set, all on the video layer on the screen (glsl-shaders is handled apart). The names in MIRRORED
// are set on both video layers (D98): they are how the picture looks and sounds (the panel's opacity is
// `brightness`), so the clip a crossfade brings in has them from its first frame, and a Blackout or a fade of the
// level during a crossfade reaches both pictures. The others are the file's own (pause, loops, a live input's keys)
// and go to the layer on the screen only.
static const char *const SETTABLE[] = {
    "pause", "speed", "volume", "mute", "loop-file", "loop-playlist", "keep-open", "image-display-duration", "end",
    "audio-device", "brightness", "video-zoom", "video-pan-x", "video-pan-y", "video-rotate", "video-crop",
    "keepaspect", "fbo-format", "screenshot-format", "screenshot-jpeg-quality", "screenshot-png-compression",
    "screenshot-png-filter", "screenshot-high-bit-depth",
    // a live input's pipe (mctl/player.py, _play_pipe, MKV_ONLY, PIPE_DEFAULTS)
    "demuxer", "demuxer-rawvideo-w", "demuxer-rawvideo-h", "demuxer-rawvideo-mp-format", "demuxer-rawvideo-fps",
    "cache", "cache-pause", "initial-audio-sync", "demuxer-readahead-secs", "demuxer-max-bytes", "vd", "ad", "sid",
    "ordered-chapters", "cover-art-auto", "embeddedfonts", "audio-delay", NULL };

static const char *const MIRRORED[] = {
    "speed", "volume", "mute", "audio-device", "brightness", "video-zoom", "video-pan-x", "video-pan-y", "video-rotate",
    "video-crop", "keepaspect", "fbo-format", "screenshot-format", "screenshot-jpeg-quality", "screenshot-png-compression",
    "screenshot-png-filter", "screenshot-high-bit-depth", NULL };

// Keys a crossfade's options, and a source's load, may hold: what Player.play sets before a load, for the incoming clip
// alone; and the decoded queue of a generated loop list (QUEUE_KEYS, D118), which goes with the load as that file's own.
static const char *const FADE_KEYS[] = { "keep-open", "image-display-duration", "vd-queue-enable", "vd-queue-max-samples",
                                         "vd-queue-max-secs", NULL };
static const char *const QUEUE_KEYS[] = { "vd-queue-enable", "vd-queue-max-samples", "vd-queue-max-secs", NULL };

// Sources 2 to N (D101): what may be set on one, and what of it may be read. `brightness` is also the panel's level:
// a set_property of it on the socket (opacity, Blackout, a fade) reaches every source, so a source's own brightness
// lasts until the next change of the level.
static const char *const SOURCE_SET[] = { "pause", "loop-file", "loop-playlist", "speed", "brightness", NULL };
static const char *const SOURCE_GET[] = { "path", "pause", "idle-active", "time-pos", "duration", "width", "height",
                                          "playlist-count", "playlist-pos", "loop-file", "loop-playlist", "speed",
                                          "brightness", "aid", "current-ao", "keepaspect", "fbo-format",
                                          "demuxer-max-bytes", "demuxer-max-back-bytes", NULL };
// Names set on source 1 that reach the other sources too: the picture's level, and the mapping's stretch of the
// picture to the whole frame with its 8-bit buffers (Player.set_mapping_mode). Without keepaspect a source's picture
// was letterboxed inside its texture, so a surface showed black bars where the picture's edge should be.
static const char *const TO_SOURCES[] = { "brightness", "keepaspect", "fbo-format", NULL };

// Keys loadfile's options may hold (the pipe's, set with the load on mpv 0.38 and later).
static const char *const LOAD_KEYS[] = {
    "demuxer", "demuxer-rawvideo-w", "demuxer-rawvideo-h", "demuxer-rawvideo-mp-format", "demuxer-rawvideo-fps",
    "cache", "cache-pause", "initial-audio-sync", "demuxer-readahead-secs", "demuxer-max-bytes", "audio-delay",
    "vd-queue-enable", "vd-queue-max-samples", "vd-queue-max-secs", NULL };

static int in_list(const char *const *list, const char *s)
{
    for (int i = 0; list[i]; i++)
        if (!strcmp(list[i], s)) return 1;
    return 0;
}

/* ---- replies -------------------------------------------------------------------------------------------------- */
static void reply(int fd, const mpv_node *id, const char *error, const mpv_node *data)
{
    Buf b;
    buf_init(&b);
    buf_str(&b, "{");
    if (data) {
        buf_str(&b, "\"data\":");
        json_write(&b, data);
        buf_str(&b, ",");
    }
    buf_str(&b, "\"error\":");
    json_write_string(&b, error);
    if (id) {
        buf_str(&b, ",\"request_id\":");
        json_write(&b, id);
    } else {
        buf_str(&b, ",\"request_id\":0");
    }
    buf_str(&b, "}\n");
    if (!b.failed && !t_send_failed) {
        size_t off = 0;
        while (off < b.len) {
            ssize_t w = send(fd, b.p + off, b.len - off, MSG_NOSIGNAL);
            if (w < 0 && errno == EINTR) continue;
            if (w <= 0) {
                // gone, or not reading (SO_SNDTIMEO ran out): an answer cut in two is no answer, so the client goes
                if (w < 0 && (errno == EAGAIN || errno == EWOULDBLOCK))
                    LOG("ipc: a client took no answer for %d seconds; it is dropped", SEND_SECONDS);
                t_send_failed = 1;
                break;
            }
            off += (size_t)w;
        }
    }
    buf_free(&b);
}

static mpv_node node_int(int64_t v) { mpv_node n = { .format = MPV_FORMAT_INT64 }; n.u.int64 = v; return n; }
static mpv_node node_dbl(double v) { mpv_node n = { .format = MPV_FORMAT_DOUBLE }; n.u.double_ = v; return n; }
static mpv_node node_str(const char *s) { mpv_node n = { .format = MPV_FORMAT_STRING }; n.u.string = (char *)s; return n; }

static const mpv_node *arg(const mpv_node *cmd, int i)
{
    mpv_node_list *l = cmd->u.list;
    return i < l->num ? &l->values[i] : NULL;
}

static const char *arg_str(const mpv_node *cmd, int i)
{
    const mpv_node *a = arg(cmd, i);
    return a && a->format == MPV_FORMAT_STRING ? a->u.string : NULL;
}

static int is_num(const mpv_node *a) { return a && (a->format == MPV_FORMAT_INT64 || a->format == MPV_FORMAT_DOUBLE); }
static double num(const mpv_node *a) { return a->format == MPV_FORMAT_INT64 ? (double)a->u.int64 : a->u.double_; }

// Run a command on one of the libmpv instances and answer with its result.
static void forward(int fd, const mpv_node *id, mpv_handle *h, const mpv_node *cmd)
{
    mpv_node res;
    int r = mpv_command_node(h, (mpv_node *)cmd, &res);
    if (r < 0) {
        reply(fd, id, mpv_error_string(r), NULL);
        return;
    }
    reply(fd, id, "success", res.format == MPV_FORMAT_NONE ? NULL : &res);
    mpv_free_node_contents(&res);
}

static int plain_value(const char *v)
{
    if (!*v || strlen(v) > 64) return 0;
    for (const char *c = v; *c; c++)
        if (!((*c >= 'a' && *c <= 'z') || (*c >= 'A' && *c <= 'Z') || (*c >= '0' && *c <= '9') || *c == '.' || *c == '-' || *c == '_'))
            return 0;
    return 1;
}

// loadfile's per-file options: "k=v,k=v", every key from LOAD_KEYS and every value plain.
static int options_ok(const char *s, const char *const *keys);
static int load_options_ok(const char *s) { return options_ok(s, LOAD_KEYS); }

static int options_ok(const char *s, const char *const *keys)
{
    if (strlen(s) > 1024) return 0;
    char *copy = strdup(s), *save = NULL;
    if (!copy) return 0;
    int ok = 1;
    for (char *part = strtok_r(copy, ",", &save); part && ok; part = strtok_r(NULL, ",", &save)) {
        char *eq = strchr(part, '=');
        if (!eq) { ok = 0; break; }
        *eq = 0;
        ok = in_list(keys, part) && plain_value(eq + 1);
    }
    free(copy);
    return ok;
}

// `end`: where the file that plays stops (Loop off on a generated list, D118, whose loop-file does not end it). "none" or
// a plain number of seconds. It is set as the file's own: mpv's plain `end` stays for the next file, on this layer, and
// a clip loaded later, after a crossfade too, would stop there.
static int set_end(mpv_handle *h, const mpv_node *v)
{
    if (v->format != MPV_FORMAT_STRING) return MPV_ERROR_INVALID_PARAMETER;
    const char *s = v->u.string;
    if (strcmp(s, "none")) {
        int dots = 0, digits = 0;
        for (const char *c = s; *c; c++) {
            if (*c == '.') dots++;
            else if (*c >= '0' && *c <= '9') digits++;
            else return MPV_ERROR_INVALID_PARAMETER;
        }
        if (!digits || dots > 1 || strlen(s) > 20) return MPV_ERROR_INVALID_PARAMETER;
    }
    return mpv_set_property_string(h, "file-local-options/end", s);
}

static int seek_flags_ok(const char *s)
{
    static const char *const words[] = { "relative", "absolute", "absolute-percent", "relative-percent", "exact", "keyframes", NULL };
    char *copy = strdup(s), *save = NULL;
    if (!copy) return 0;
    int ok = *s != 0;
    for (char *w = strtok_r(copy, "+", &save); w && ok; w = strtok_r(NULL, "+", &save)) ok = in_list(words, w);
    free(copy);
    return ok;
}

/* ---- the two video layers (D98) ------------------------------------------------------------------------------------ */
// One change of the layers' roles at a time: a crossfade, and the loads and stops that end one, take this lock
// (never the render thread). Under it a client's thread may wait on libmpv; app.lock is only taken for moments.
static pthread_mutex_t layer_lock = PTHREAD_MUTEX_INITIALIZER;

// A name of how the picture looks, set on the layer on the screen and then on the other one. The answer is the
// front's; the other layer's refusal is only logged (it is idle or on its way out, and gets the value again with
// the next set).
static int set_both(const char *name, const mpv_node *v)
{
    int f = front_layer();
    int r = mpv_set_property(app.layer[f], name, MPV_FORMAT_NODE, (void *)v);
    if (r >= 0) {
        int r2 = mpv_set_property(app.layer[1 - f], name, MPV_FORMAT_NODE, (void *)v);
        if (r2 < 0 && app.cfg->verbose) LOG("ipc: %s on the second layer: %s", name, mpv_error_string(r2));
        // the level reaches sources 2 to N too (D101): a Blackout darkens every picture the mapping shows
        for (int k = LAYERS; in_list(TO_SOURCES, name) && k < LAYERS + app.nsources - 1; k++) {
            int r3 = mpv_set_property(app.layer[k], name, MPV_FORMAT_NODE, (void *)v);
            if (r3 < 0 && app.cfg->verbose) LOG("ipc: %s on source %d: %s", name, k, mpv_error_string(r3));
        }
    }
    return r;
}

// The same for a command on the video filters (a flip), whose answer is the front's.
static int command_both(const mpv_node *cmd, mpv_node *res)
{
    int f = front_layer();
    int r = mpv_command_node(app.layer[f], (mpv_node *)cmd, res);
    mpv_node other;
    if (mpv_command_node(app.layer[1 - f], (mpv_node *)cmd, &other) >= 0) mpv_free_node_contents(&other);
    return r;
}

static int set_str(mpv_handle *h, const char *name, const char *v) { return mpv_set_property_string(h, name, v); }

// A crossfade that is on its way ends now (under layer_lock): its incoming clip is the picture from here on, the
// outgoing layer is stopped and idle. Called before anything that changes what the front plays (a load, a stop, a
// step in its list, a new crossfade), so nothing is ever mixed with a picture nobody asked for.
// The layer a mctl-fade-to-program is building a program into while layer_lock is let go (D130, slice 3), or -1. Under
// layer_lock. Every command that ends a fade ends the build too (end_fade): the builder finds -1 when it takes the lock
// again, answers that the layer was ended, and the program is asked off.
static int building = -1;

static void end_fade(void)
{
    pthread_mutex_lock(&app.lock);
    if (building >= 0) {
        FxSlot *b = &app.gen[building];
        if (b->pending) b->dropped = b->asked;
        fx_prog_free(b->pending);
        b->pending = NULL;
        b->pending_clear = 1;
        b->asked++;
        building = -1;
    }
    int was = app.fade.phase != FADE_OFF, back = 1 - app.front;
    if (was) {
        app.fade.phase = FADE_OFF;
        app.fades_cut++;
        // the outgoing layer's generator (D130) is asked off too: this thread only asks, the render thread frees its GL
        // objects at the top of its next turn (fx_take). A load that was waiting for that layer is dropped with it.
        FxSlot *g = &app.gen[back];
        if (g->pending) g->dropped = g->asked;      // the load waiting there is told it was not built
        fx_prog_free(g->pending);
        g->pending = NULL;
        g->pending_clear = 1;
        g->asked++;
    }
    pthread_mutex_unlock(&app.lock);
    if (was) {
        const char *stop[] = { "stop", NULL };
        mpv_command(app.layer[back], stop);
        wake_render();
    }
}

// ["mctl-crossfade", URL, SECONDS, OPTIONS?]: the incoming clip is loaded into the idle layer, which is the one the
// socket speaks to from this moment (path, pause, time-pos, the loops, a seek: the new clip's, as after a loadfile);
// the outgoing clip plays on under it, silent (its sound stops at the tap, as D71's freeze stopped it: one sound
// device, one player on it at a time), and the render thread mixes the two from the incoming clip's first frame on,
// over SECONDS, then stops the outgoing one. OPTIONS: "keep-open=..,image-display-duration=.." for the incoming clip.
//
// ["mctl-crossfade", URL, SECONDS, OPTIONS, MOVE]: all of that, and the picture is a wipe or a slide (MOVE_LIST, the
// panel's names, D111) instead of a mix: the same layers, the same clock, the same ends. The property's `moves` says so;
// a renderer before this one refuses the fifth word.
//
// With nothing loaded on the screen (after a Stop, at power-up) there is nothing to fade from: the clip is loaded into
// the front layer as a loadfile would load it, which is a cut, as D71 starts the clip "as with a cut" there.
//
// The sound is handed over in an order that never has two cores on the device at once: the incoming clip is loaded
// with no sound track, the outgoing layer's sound is taken off, this thread waits (at most SOUND_WAIT seconds) until
// that core has closed its audio output (`current-ao` unavailable), and only then is the incoming clip given its sound.
#define SOUND_WAIT 1.0
#define STOP_WAIT 1.0

// The stop that ended the last fade on this layer has been run. It is queued (the render thread never waits on
// libmpv), and libmpv runs a blocking command ahead of what is queued, so a load sent now would go first and the stop
// would take the new clip with it: a crossfade asked just as the last one ended would wait out FADE_FIRST_FRAME and
// fade to nothing. Bounded: a core that does not answer in STOP_WAIT seconds is loaded into anyway, as before.
static void wait_for_stop(int layer)
{
    double until = now_s() + STOP_WAIT;
    while (__atomic_load_n(&app.stops_done[layer], __ATOMIC_ACQUIRE) < __atomic_load_n(&app.stops_asked[layer], __ATOMIC_ACQUIRE)) {
        if (now_s() >= until) {
            LOG("ipc: mctl-crossfade: layer %d has not run its stop after %.1f s", layer, STOP_WAIT);
            return;
        }
        struct timespec ts = { 0, 1000 * 1000 };
        nanosleep(&ts, NULL);
    }
}

// The pairs of "k=v,k=v" (already checked against FADE_KEYS) that go with the load, for that file alone: loadfile's
// fourth argument after its index. Nothing in `out` when there are none, and the load is as it always was. On a libmpv
// whose loadfile has no index (0.35) such a load is refused, and the panel loads the plain clip.
#define QUEUE_OPTIONS 300
static void load_part(const char *opts, char *out, size_t n)
{
    out[0] = 0;
    char *copy = opts ? strdup(opts) : NULL, *save = NULL;
    if (!copy) return;
    for (char *part = strtok_r(copy, ",", &save); part; part = strtok_r(NULL, ",", &save)) {
        char *eq = strchr(part, '=');
        *eq = 0;
        if (!in_list(QUEUE_KEYS, part)) continue;
        *eq = '=';
        size_t used = strlen(out);
        snprintf(out + used, n - used, "%s%s", used ? "," : "", part);
    }
    free(copy);
}

// "k=v,k=v" (already checked against FADE_KEYS) set on `h`, but for what goes with the load (load_part); the first
// refusal is the answer
static int apply_options(mpv_handle *h, const char *opts)
{
    if (!opts) return 0;
    char *copy = strdup(opts), *save = NULL;
    if (!copy) return MPV_ERROR_NOMEM;
    int r = 0;
    for (char *part = strtok_r(copy, ",", &save); part && r >= 0; part = strtok_r(NULL, ",", &save)) {
        char *eq = strchr(part, '=');
        *eq = 0;
        if (!in_list(QUEUE_KEYS, part)) r = set_str(h, part, eq + 1);
    }
    free(copy);
    return r;
}

static int has_audio_out(mpv_handle *h)
{
    char *ao = mpv_get_property_string(h, "current-ao");
    int open = ao != NULL;
    mpv_free(ao);
    return open;
}

// Source 1's sound goes with the front layer: the other layer's track is taken off, this thread waits (at most
// SOUND_WAIT seconds) until that core has closed its sound output, and only then is the layer `to` given its track.
// Every load the socket starts on source 1 comes here (a crossfade, its cut, a loadfile, a step in the list), so a
// layer that was once a fade's outgoing one (aid=no) never plays silent later, and two cores never hold the device at
// once. mpv's own step to the next file in the list needs nothing: the layer already has its track. Under layer_lock.
static void give_sound(int to, const char *who)
{
    mpv_handle *from = app.layer[1 - to];
    int r = set_str(from, "aid", "no");
    if (r < 0) LOG("ipc: %s: the other layer's sound could not be taken off: %s", who, mpv_error_string(r));
    double until = now_s() + SOUND_WAIT;
    while (has_audio_out(from) && now_s() < until) {
        struct timespec ts = { 0, 5 * 1000 * 1000 };
        nanosleep(&ts, NULL);
    }
    if (has_audio_out(from)) {
        LOG("ipc: %s: the other layer still holds the sound device after %.1f s; this clip may be silent", who, SOUND_WAIT);
        pthread_mutex_lock(&app.lock);
        app.sound_held++;
        pthread_mutex_unlock(&app.lock);
    }
    r = set_str(app.layer[to], "aid", "auto");
    if (r < 0) LOG("ipc: %s: the sound could not be given to the front layer: %s", who, mpv_error_string(r));
}

static void crossfade(int fd, const mpv_node *id, const mpv_node *cmd)
{
    int nargs = cmd->u.list->num;
    const char *url = arg_str(cmd, 1);
    const mpv_node *secs = arg(cmd, 2);
    const char *opts = nargs >= 4 ? arg_str(cmd, 3) : NULL;
    const char *word = nargs == 5 ? arg_str(cmd, 4) : NULL;
    const Move *move = NULL;
    for (int i = 0; word && i < MOVES; i++) if (!strcmp(word, MOVE_LIST[i].name)) move = &MOVE_LIST[i];
    double s = is_num(secs) ? num(secs) : -1;
    if (!url || !*url || strlen(url) > 4096 || !(s >= 0 && s <= FADE_MAX_SECONDS) || (nargs >= 4 && (!opts || !options_ok(opts, FADE_KEYS)))
        || (nargs == 5 && !move)) {
        reply(fd, id, "invalid parameter", NULL);
        return;
    }
    char queue[QUEUE_OPTIONS];
    load_part(opts, queue, sizeof queue);
    const char *load[] = { "loadfile", url, "replace", *queue ? "-1" : NULL, *queue ? queue : NULL, NULL };
    pthread_mutex_lock(&layer_lock);
    end_fade();
    int out = front_layer(), in = 1 - out;
    mpv_handle *H = app.layer[in], *O = app.layer[out];
    int idle = 0;
    pthread_mutex_lock(&app.lock);
    int out_gen = app.gen[out].on;      // the outgoing layer's picture is a generator: there is something to fade from (D130)
    pthread_mutex_unlock(&app.lock);
    if (mpv_get_property(O, "idle-active", MPV_FORMAT_FLAG, &idle) >= 0 && idle && !out_gen) {
        // nothing on the screen to fade from (no clip, no generator): a cut, into the front layer
        set_str(O, "pause", "no");
        set_str(O, "keep-open", "no");
        give_sound(out, "mctl-crossfade");      // the front may have been a fade's outgoing layer, its sound off
        int r = apply_options(O, opts);
        if (r >= 0) r = mpv_command(O, load);
        pthread_mutex_lock(&app.lock);
        if (r >= 0) app.fades_from_nothing++;
        app.fade.move = move;           // `fade-kind` says this cut's kind, not the last transition that ran
        app.fade.steps = 0;
        pthread_mutex_unlock(&app.lock);
        pthread_mutex_unlock(&layer_lock);
        reply(fd, id, r < 0 ? mpv_error_string(r) : "success", NULL);
        return;
    }
    wait_for_stop(in);
    // the incoming layer as a fresh player for this clip: playing, no sound yet (below), and the file's own options
    set_str(H, "pause", "no");
    set_str(H, "keep-open", "no");
    set_str(H, "aid", "no");
    int r = apply_options(H, opts);
    int base = __atomic_load_n(&app.starts[in], __ATOMIC_ACQUIRE);
    char *kept = NULL;
    if (r >= 0) {
        // the outgoing clip keeps its last frame if it ends during the fade, instead of going idle and black; it is
        // stopped at the end anyway
        kept = mpv_get_property_string(O, "keep-open");
        set_str(O, "keep-open", "yes");
        r = mpv_command(H, load);
        if (r < 0 && kept) set_str(O, "keep-open", kept);      // refused: nothing changed on the screen
    }
    mpv_free(kept);
    if (r < 0) {
        pthread_mutex_unlock(&layer_lock);
        LOG("ipc: mctl-crossfade: the incoming clip was not loaded: %s", mpv_error_string(r));
        reply(fd, id, mpv_error_string(r), NULL);
        return;
    }
    // the sound: off the outgoing core, its output closed, then on the incoming one
    give_sound(in, "mctl-crossfade");
    pthread_mutex_lock(&app.lock);
    app.fade.phase = FADE_WAITING;
    app.fade.seconds = s;
    app.fade.asked = now_s();
    app.fade.progress = 0.0;
    app.fade.base_starts = base;
    app.fade.move = move;
    app.fade.steps = 0;
    app.fade.program = 0;
    app.fades++;
    __atomic_store_n(&app.front, in, __ATOMIC_RELEASE);
    pthread_mutex_unlock(&app.lock);
    pthread_mutex_unlock(&layer_lock);
    wake_render();
    reply(fd, id, "success", NULL);
}

// A command that changes what the front plays: a crossfade on its way ends first (end_fade), then the command goes
// to the front. One that may start a clip there (`plays`: any loadfile, playlist-next, playlist-prev) gives the front
// its sound first; on a front that already plays with its sound that changes nothing.
// The answer is sent after the lock is let go: a client that does not read must not hold up the layers.
static void forward_front(int fd, const mpv_node *id, const mpv_node *cmd, int ends_fade, int plays)
{
    mpv_node res;
    pthread_mutex_lock(&layer_lock);
    if (ends_fade) end_fade();
    if (plays) give_sound(front_layer(), arg_str(cmd, 0));
    int r = mpv_command_node(front_handle(), (mpv_node *)cmd, &res);
    pthread_mutex_unlock(&layer_lock);
    if (r < 0) {
        reply(fd, id, mpv_error_string(r), NULL);
        return;
    }
    reply(fd, id, "success", res.format == MPV_FORMAT_NONE ? NULL : &res);
    mpv_free_node_contents(&res);
}

/* ---- sources 2 to N (D101) ------------------------------------------------------------------------------------------ */
// ["mctl-source", N, "loadfile", URL, FLAG?, OPTIONS?]  FLAG: replace (the default), append or append-play; OPTIONS:
//                                                      "keep-open=..,image-display-duration=.." set on that source
//                                                      before the load (it has nobody else's file to disturb)
// ["mctl-source", N, "stop"]
// ["mctl-source", N, "set_property", NAME, VALUE]       NAME from SOURCE_SET
// ["mctl-source", N, "get_property", NAME]              NAME from SOURCE_GET
// N is 2 to the number of sources this run has. Source 1 is spoken to by every other command, as before. A load
// here is a cut: the crossfade (D98) is source 1's alone in this step. The source plays with no sound (aid=no from
// its start, and aid is on no list). A source's core is its own: nothing here takes layer_lock, and the render
// thread is never waited on.
static int source_level_native(int s)
{
    pthread_mutex_lock(&app.lock);
    int on = app.level_native[s];
    pthread_mutex_unlock(&app.lock);
    return on;
}

static void source_command(int fd, const mpv_node *id, const mpv_node *cmd)
{
    int nargs = cmd->u.list->num;
    const mpv_node *n = arg(cmd, 1);
    const char *what = arg_str(cmd, 2);
    if (!n || n->format != MPV_FORMAT_INT64 || n->u.int64 < 2 || n->u.int64 > app.nsources || !what) {
        reply(fd, id, "invalid parameter", NULL);
        return;
    }
    int k = (int)n->u.int64;
    mpv_handle *h = app.layer[k];
    if (!strcmp(what, "loadfile") && nargs >= 4 && nargs <= 6) {
        static const char *const flags[] = { "replace", "append", "append-play", NULL };
        const char *url = arg_str(cmd, 3);
        const char *flag = nargs >= 5 ? arg_str(cmd, 4) : "replace";
        const char *opts = nargs == 6 ? arg_str(cmd, 5) : NULL;
        if (!url || !*url || strlen(url) > 4096 || !flag || !in_list(flags, flag) || (nargs == 6 && (!opts || !options_ok(opts, FADE_KEYS)))) {
            reply(fd, id, "invalid parameter", NULL);
            return;
        }
        int r = apply_options(h, opts);
        char queue[QUEUE_OPTIONS];
        load_part(opts, queue, sizeof queue);
        const char *load[] = { "loadfile", url, flag, *queue ? "-1" : NULL, *queue ? queue : NULL, NULL };
        if (r >= 0) r = mpv_command(h, load);
        if (r >= 0) __atomic_add_fetch(&app.source_loads[k], 1, __ATOMIC_RELAXED);
        reply(fd, id, r < 0 ? mpv_error_string(r) : "success", NULL);
    } else if (!strcmp(what, "stop") && nargs == 3) {
        const char *stop[] = { "stop", NULL };
        int r = mpv_command(h, stop);
        reply(fd, id, r < 0 ? mpv_error_string(r) : "success", NULL);
    } else if (!strcmp(what, "set_property") && nargs == 5 && arg_str(cmd, 3) && !strcmp(arg_str(cmd, 3), "opacity")) {
        // the source's mix (D101): read by the render loop once a frame
        const mpv_node *v = arg(cmd, 4);
        double o = is_num(v) ? num(v) : -1;
        if (!(o >= 0.0 && o <= 1.0)) { reply(fd, id, "invalid parameter", NULL); return; }
        pthread_mutex_lock(&app.lock);
        app.opacity[k] = (float)o;
        pthread_mutex_unlock(&app.lock);
        wake_render();
        reply(fd, id, "success", NULL);
    } else if (!strcmp(what, "set_property") && nargs == 5 && arg_str(cmd, 3) && !strcmp(arg_str(cmd, 3), "blend")) {
        const char *b = arg_str(cmd, 4);
        int found = -1;
        for (int i = 0; b && i < BLENDS; i++) if (!strcmp(b, BLEND_NAMES[i])) found = i;
        if (found < 0) { reply(fd, id, "invalid parameter", NULL); return; }
        pthread_mutex_lock(&app.lock);
        app.blend[k] = found;
        pthread_mutex_unlock(&app.lock);
        reply(fd, id, "success", NULL);
    } else if (!strcmp(what, "get_property") && nargs == 4 && arg_str(cmd, 3)
               && (!strcmp(arg_str(cmd, 3), "opacity") || !strcmp(arg_str(cmd, 3), "blend"))) {
        pthread_mutex_lock(&app.lock);
        double o = app.opacity[k];
        int b = app.blend[k];
        pthread_mutex_unlock(&app.lock);
        mpv_node d = !strcmp(arg_str(cmd, 3), "opacity") ? node_dbl(o) : node_str(BLEND_NAMES[b]);
        reply(fd, id, "success", &d);
    } else if (!strcmp(what, "set_property") && nargs == 5 && arg_str(cmd, 3) && !strcmp(arg_str(cmd, 3), "brightness")
               && is_num(arg(cmd, 4)) && num(arg(cmd, 4)) >= -100 && num(arg(cmd, 4)) <= 100) {
        // the source's own level (D101), kept (D106): while it has a program on, the renderer draws it after them
        pthread_mutex_lock(&layer_lock);
        pthread_mutex_lock(&app.lock);
        int native = app.level_native[k - 1];
        pthread_mutex_unlock(&app.lock);
        int r = native ? 0 : mpv_set_property(h, "brightness", MPV_FORMAT_NODE, (void *)arg(cmd, 4));
        if (r >= 0) {                       // kept only when mpv took it (a refused value changes nothing)
            pthread_mutex_lock(&app.lock);
            app.level[k - 1] = num(arg(cmd, 4));
            pthread_mutex_unlock(&app.lock);
        }
        pthread_mutex_unlock(&layer_lock);
        wake_render();
        reply(fd, id, r < 0 ? mpv_error_string(r) : "success", NULL);
    } else if (!strcmp(what, "get_property") && nargs == 4 && arg_str(cmd, 3) && !strcmp(arg_str(cmd, 3), "brightness")
               && source_level_native(k - 1)) {
        pthread_mutex_lock(&app.lock);
        mpv_node d = node_dbl(app.level[k - 1]);
        pthread_mutex_unlock(&app.lock);
        reply(fd, id, "success", &d);
    } else if (!strcmp(what, "set_property") && nargs == 5 && arg_str(cmd, 3)) {
        if (!in_list(SOURCE_SET, arg_str(cmd, 3))) {
            LOG("ipc: mctl-source set_property %s is not on the list", arg_str(cmd, 3));
            reply(fd, id, "property not found", NULL);
            return;
        }
        int r = mpv_set_property(h, arg_str(cmd, 3), MPV_FORMAT_NODE, (void *)arg(cmd, 4));
        reply(fd, id, r < 0 ? mpv_error_string(r) : "success", NULL);
    } else if (!strcmp(what, "get_property") && nargs == 4 && arg_str(cmd, 3)) {
        if (!in_list(SOURCE_GET, arg_str(cmd, 3))) { reply(fd, id, "property not found", NULL); return; }
        mpv_node res;
        int r = mpv_get_property(h, arg_str(cmd, 3), MPV_FORMAT_NODE, &res);
        if (r < 0) { reply(fd, id, mpv_error_string(r), NULL); return; }
        reply(fd, id, "success", &res);
        mpv_free_node_contents(&res);
    } else {
        reply(fd, id, "invalid parameter", NULL);
    }
}

// get_property mctl-sources: one map a source, from 1. What each plays, whether it is idle, the frames it converted
// and its picture's height (the panel's warning about load). Asks the cores (a client's thread may): never read to
// time anything.
static void heap_property(int fd, const mpv_node *id)
{
    // get_property mctl-heap (J-157): the heap's bytes in use and free (held by malloc, not given back), in blocks mapped
    // on their own, and from the system for the arenas; the threshold this program set (0: glibc's or the environment's);
    // the trims after a clip's end. mallinfo walks every arena under its lock, so it is a property of its own, asked by a
    // test or a person, never with the counters of mctl-render that the panel and the pacing tests read often.
#ifdef __GLIBC__
#if __GLIBC_PREREQ(2, 33)
    struct mallinfo2 mi = mallinfo2();
#else
    struct mallinfo mi = mallinfo();    // int fields: wrong past 2 GiB, enough to see a trend (Debian 11's glibc 2.31)
#endif
    static const char *const keys[] = { "used", "free", "mapped", "arena", "threshold", "trims", "trim-ms", "trim-ms-max" };
    mpv_node vals[8] = { node_int((int64_t)mi.uordblks), node_int((int64_t)mi.fordblks), node_int((int64_t)mi.hblkhd),
                         node_int((int64_t)mi.arena), node_int(app.heap_threshold),
                         node_int(__atomic_load_n(&app.heap_trims, __ATOMIC_RELAXED)),
                         node_dbl(__atomic_load_n(&app.heap_trim_us, __ATOMIC_RELAXED) / 1000.0),
                         node_dbl(__atomic_load_n(&app.heap_trim_us_max, __ATOMIC_RELAXED) / 1000.0) };
    mpv_node_list list = { .num = 8, .values = vals, .keys = (char **)keys };
    mpv_node d = { .format = MPV_FORMAT_NODE_MAP, .u.list = &list };
    reply(fd, id, "success", &d);
#else
    reply(fd, id, "property unavailable", NULL);
#endif
}

static void sources_property(int fd, const mpv_node *id)
{
    static const char *const keys[] = { "source", "idle", "path", "drawn", "height", "pause", "loads", "opacity", "blend" };
    mpv_node maps[MAX_SOURCES], vals[MAX_SOURCES][9];
    float opacity[MAX_LAYERS];
    int blend[MAX_LAYERS];
    pthread_mutex_lock(&app.lock);
    memcpy(opacity, app.opacity, sizeof opacity);
    memcpy(blend, app.blend, sizeof blend);
    pthread_mutex_unlock(&app.lock);
    mpv_node_list lists[MAX_SOURCES];
    char *paths[MAX_SOURCES] = { 0 };
    int ns = app.nsources;
    for (int s = 1; s <= ns; s++) {
        int li = s == 1 ? front_layer() : s;
        mpv_handle *h = app.layer[li];
        int idle = __atomic_load_n(&app.idle[li], __ATOMIC_ACQUIRE);
        paths[s - 1] = idle ? NULL : mpv_get_property_string(h, "path");
        int64_t height = 0;
        int have_h = !idle && mpv_get_property(h, "height", MPV_FORMAT_INT64, &height) >= 0;
        int pause = 0;
        mpv_get_property(h, "pause", MPV_FORMAT_FLAG, &pause);
        long drawn = s == 1 ? __atomic_load_n(&app.layer_drawn[0], __ATOMIC_RELAXED) + __atomic_load_n(&app.layer_drawn[1], __ATOMIC_RELAXED)
                            : __atomic_load_n(&app.layer_drawn[li], __ATOMIC_RELAXED);
        mpv_node *v = vals[s - 1];
        v[0] = node_int(s);
        v[1] = (mpv_node){ .format = MPV_FORMAT_FLAG };
        v[1].u.flag = idle;
        v[2] = paths[s - 1] ? node_str(paths[s - 1]) : (mpv_node){ .format = MPV_FORMAT_NONE };
        v[3] = node_int(drawn);
        v[4] = have_h ? node_int(height) : (mpv_node){ .format = MPV_FORMAT_NONE };
        v[5] = (mpv_node){ .format = MPV_FORMAT_FLAG };
        v[5].u.flag = pause;
        v[6] = node_int(s == 1 ? 0 : __atomic_load_n(&app.source_loads[li], __ATOMIC_RELAXED));
        v[7] = node_dbl(s == 1 ? 1.0 : opacity[li]);         // source 1 is the program: its level is the Mix's
        v[8] = node_str(BLEND_NAMES[s == 1 ? BLEND_NORMAL : blend[li]]);
        lists[s - 1] = (mpv_node_list){ .num = 9, .values = v, .keys = (char **)keys };
        maps[s - 1].format = MPV_FORMAT_NODE_MAP;
        maps[s - 1].u.list = &lists[s - 1];
    }
    mpv_node_list all = { .num = ns, .values = maps };
    mpv_node d = { .format = MPV_FORMAT_NODE_ARRAY };
    d.u.list = &all;
    reply(fd, id, "success", &d);
    for (int s = 0; s < ns; s++) mpv_free(paths[s]);
}

// ["mctl-graphic", "load", N, PATH, W, H, LINES]  a graphic's picture (D129, gfx.c): PATH is an absolute file of W x H pixels
//                                    of premultiplied B G R A (the rasteriser's), LINES the lines of text in it (1 to 6)
// ["mctl-graphic", "set", N, {x, y, motion, seconds, out, speed, loop, opacity}]   place and motion; all or nothing
// ["mctl-graphic", "show" | "hide" | "replay" | "clear", N]   ("show" may take a fourth word, "still": the fade or typing is not played)
// N is the slot, 1 to 8. get_property mctl-graphics says what each slot holds and how often it was drawn. Every handler
// here takes app.lock alone and briefly (gfx.c), so any number of clients may speak at once and none waits on another.
static int gfx_motion_of(const char *s)
{
    for (int i = 0; i < GM_N; i++)
        if (!strcmp(s, GFX_MOTIONS[i])) return i;
    return -1;
}

static int gfx_num(const mpv_node *v, double lo, double hi, double *out)
{
    if (!is_num(v)) return 0;
    double d = num(v);
    if (!(d >= lo && d <= hi)) return 0;           // (NaN is refused here: it is in neither range)
    *out = d;
    return 1;
}

static void graphic_command(int fd, const mpv_node *id, const mpv_node *cmd)
{
    int nargs = cmd->u.list->num;
    const char *what = arg_str(cmd, 1);
    const mpv_node *n = arg(cmd, 2);
    if (!what || !n || n->format != MPV_FORMAT_INT64 || n->u.int64 < 1 || n->u.int64 > GFX_SLOTS) { reply(fd, id, "invalid parameter", NULL); return; }
    int slot = (int)n->u.int64 - 1;
    if (!strcmp(what, "load") && nargs == 7) {
        const mpv_node *w = arg(cmd, 4), *h = arg(cmd, 5), *l = arg(cmd, 6);
        if (!arg_str(cmd, 3) || w->format != MPV_FORMAT_INT64 || h->format != MPV_FORMAT_INT64 || l->format != MPV_FORMAT_INT64
            || w->u.int64 < 1 || h->u.int64 < 1 || w->u.int64 > 65536 || h->u.int64 > 65536 || l->u.int64 < 1 || l->u.int64 > GFX_LINES) {
            reply(fd, id, "invalid parameter", NULL);
            return;
        }
        const char *why = gfx_load(slot, arg_str(cmd, 3), (int)w->u.int64, (int)h->u.int64, (int)l->u.int64);
        reply(fd, id, why ? why : "success", NULL);
    } else if (!strcmp(what, "set") && nargs == 4) {
        const mpv_node *m = arg(cmd, 3);
        if (m->format != MPV_FORMAT_NODE_MAP || m->u.list->num < 1 || m->u.list->num > 8) { reply(fd, id, "invalid parameter", NULL); return; }
        GfxSet g = { 0 };
        int ok = 1;
        for (int i = 0; ok && i < m->u.list->num; i++) {
            const char *k = m->u.list->keys[i];
            const mpv_node *v = &m->u.list->values[i];
            if (!strcmp(k, "x")) { ok = gfx_num(v, -16384, 16384, &g.x); g.mask |= GS_X; }
            else if (!strcmp(k, "y")) { ok = gfx_num(v, -16384, 16384, &g.y); g.mask |= GS_Y; }
            else if (!strcmp(k, "opacity")) { ok = gfx_num(v, 0, 1, &g.opacity); g.mask |= GS_OPACITY; }
            else if (!strcmp(k, "seconds")) { ok = gfx_num(v, 0, GFX_SECONDS_MAX, &g.seconds); g.mask |= GS_SECONDS; }
            else if (!strcmp(k, "out")) { ok = gfx_num(v, 0, GFX_SECONDS_MAX, &g.out); g.mask |= GS_OUT; }
            else if (!strcmp(k, "speed")) { ok = gfx_num(v, 1, 300, &g.speed); g.mask |= GS_SPEED; }
            else if (!strcmp(k, "loop")) { ok = v->format == MPV_FORMAT_FLAG; g.loop = ok && v->u.flag; g.mask |= GS_LOOP; }
            else if (!strcmp(k, "motion")) {
                ok = v->format == MPV_FORMAT_STRING && (g.motion = gfx_motion_of(v->u.string)) >= 0;
                g.mask |= GS_MOTION;
            } else ok = 0;
        }
        if (!ok) { reply(fd, id, "invalid parameter", NULL); return; }
        gfx_set(slot, &g);
        reply(fd, id, "success", NULL);
    } else if ((nargs == 3 || (nargs == 4 && !strcmp(what, "show") && arg_str(cmd, 3) && !strcmp(arg_str(cmd, 3), "still")))
               && (!strcmp(what, "show") || !strcmp(what, "hide") || !strcmp(what, "replay") || !strcmp(what, "clear"))) {
        if (!strcmp(what, "show")) gfx_show(slot, nargs == 4);
        else if (!strcmp(what, "hide")) gfx_hide(slot);
        else if (!strcmp(what, "replay")) gfx_replay(slot);
        else gfx_clear(slot);
        reply(fd, id, "success", NULL);
    } else {
        reply(fd, id, "invalid parameter", NULL);
    }
}

// get_property mctl-graphics: the limits, and one map a slot (from 1): what it holds, whether it is on, the alpha it was drawn
// with last and the frames it was drawn in.
static void graphics_property(int fd, const mpv_node *id)
{
    static const char *const skeys[] = { "slot", "loaded", "width", "height", "on", "motion", "alpha", "draws", "loads", "waiting" };
    static const char *const keys[] = { "slots", "side", "bytes", "bytes-max", "draws", "uploads", "gl-objects", "list" };
    mpv_node maps[GFX_SLOTS], vals[GFX_SLOTS][10];
    mpv_node_list lists[GFX_SLOTS];
    long bytes = 0;
    pthread_mutex_lock(&app.lock);
    for (int i = 0; i < GFX_SLOTS; i++) {
        const GfxSlot *s = &app.gfx[i];
        bytes += gfx_slot_bytes(s);
        mpv_node *v = vals[i];
        v[0] = node_int(i + 1);
        v[1] = (mpv_node){ .format = MPV_FORMAT_FLAG };
        v[1].u.flag = s->loaded;
        v[2] = node_int(s->loaded ? s->w : 0);
        v[3] = node_int(s->loaded ? s->h : 0);
        v[4] = (mpv_node){ .format = MPV_FORMAT_FLAG };
        v[4].u.flag = s->on;
        v[5] = node_str(GFX_MOTIONS[s->motion]);
        v[6] = node_dbl(s->alpha);
        v[7] = node_int(s->draws);
        v[8] = node_int(s->loads);
        v[9] = (mpv_node){ .format = MPV_FORMAT_FLAG };
        v[9].u.flag = s->pending != NULL;
        lists[i] = (mpv_node_list){ .num = 10, .values = v, .keys = (char **)skeys };
        maps[i].format = MPV_FORMAT_NODE_MAP;
        maps[i].u.list = &lists[i];
    }
    pthread_mutex_unlock(&app.lock);
    mpv_node_list slots = { .num = GFX_SLOTS, .values = maps };
    mpv_node arr = { .format = MPV_FORMAT_NODE_ARRAY };
    arr.u.list = &slots;
    mpv_node top[8] = { node_int(GFX_SLOTS), node_int(gfx_side_max()), node_int(bytes), node_int(GFX_BYTES_MAX),
                        node_int(__atomic_load_n(&gfx_draws_total, __ATOMIC_RELAXED)),
                        node_int(__atomic_load_n(&gfx_uploads_total, __ATOMIC_RELAXED)),
                        node_int(__atomic_load_n(&gfx_gl_objects, __ATOMIC_RELAXED)), arr };
    mpv_node_list all = { .num = 8, .values = top, .keys = (char **)keys };
    mpv_node d = { .format = MPV_FORMAT_NODE_MAP };
    d.u.list = &all;
    reply(fd, id, "success", &d);
}

/* ---- the render thread's parts ------------------------------------------------------------------------------------ */
static int wait_render(int (*done)(void), double seconds)
{
    struct timespec ts;
    clock_gettime(CLOCK_REALTIME, &ts);
    long long ns = ts.tv_nsec + (long long)(seconds * 1e9);
    ts.tv_sec += (time_t)(ns / 1000000000LL);
    ts.tv_nsec = (long)(ns % 1000000000LL);
    while (!done() && !app.quit)
        if (pthread_cond_timedwait(&app.cond, &app.lock, &ts) == ETIMEDOUT) break;
    return done();
}

static int hook_taken(void) { return !app.hook_pending; }
static int capture_taken(void) { return app.capture_done_serial == app.capture_serial; }

static void set_shaders(int fd, const mpv_node *id, const mpv_node *val)
{
    const char *paths[MAX_SHADERS];
    int np = 0;
    if (val && val->format == MPV_FORMAT_STRING && !*val->u.string) {
        np = 0;
    } else if (val && val->format == MPV_FORMAT_NODE_ARRAY) {
        mpv_node_list *l = val->u.list;
        if (l->num > MAX_SHADERS) { reply(fd, id, "invalid parameter", NULL); return; }
        for (int i = 0; i < l->num; i++) {
            if (l->values[i].format != MPV_FORMAT_STRING || l->values[i].u.string[0] != '/') { reply(fd, id, "invalid parameter", NULL); return; }
            paths[np++] = l->values[i].u.string;
        }
    } else {
        reply(fd, id, "invalid parameter", NULL);
        return;
    }
    Hook *ours = NULL;
    mpv_node items[MAX_SHADERS];
    int nmpv = 0;
    for (int i = 0; i < np; i++) {
        Hook *h = NULL;
        char err[200] = "";
        int r = hook_load(paths[i], &h, err, sizeof err);
        if (r < 0 || (r == 1 && ours)) {
            LOG("glsl-shaders: %s refused: %s", paths[i], r < 0 ? err : "a second final pass");
            hook_free(h);
            hook_free(ours);
            reply(fd, id, "invalid parameter", NULL);
            return;
        }
        if (r == 1) ours = h;
        else items[nmpv++] = node_str(paths[i]);
    }
    mpv_node_list list = { .num = nmpv, .values = items };
    mpv_node arr = { .format = MPV_FORMAT_NODE_ARRAY };
    arr.u.list = &list;
    int r = set_both("glsl-shaders", &arr);
    if (r < 0) {
        hook_free(ours);
        reply(fd, id, mpv_error_string(r), NULL);
        return;
    }
    pthread_mutex_lock(&app.lock);
    for (int i = 0; i < app.nshaders; i++) free(app.shaders[i]);
    app.nshaders = 0;
    for (int i = 0; i < np; i++) {
        app.shaders[i] = strdup(paths[i]);
        if (app.shaders[i]) app.nshaders = i + 1;
    }
    if (app.hook_pending) hook_free(app.hook_next);
    app.hook_next = ours;
    app.hook_pending = 1;
    pthread_mutex_unlock(&app.lock);
    wake_render();
    pthread_mutex_lock(&app.lock);
    wait_render(hook_taken, 3.0);
    pthread_mutex_unlock(&app.lock);
    reply(fd, id, "success", NULL);
}

/* ---- the renderer's own programs (D106) ---------------------------------------------------------------------------- */
// ["mctl-shader", "load", SOURCE, SLOT, PATH]   a program file (fx.c) into a slot: 0 the generator, 1 the effect.
//                                              Answered once the render thread has built it (at most 3 s): "success",
//                                              or why the GPU refused it (the program before it then runs on)
// ["mctl-shader", "clear", SOURCE, SLOT]
// ["mctl-shader", "set", SOURCE, SLOT, {NAME: VALUE, ...}]   inputs by name, and @speed, @hue, @gain, @amount, @offset;
//                                              all of one set are taken in one frame. Nothing is built again.
// SOURCE is 1 to the number of sources; slot 0 is a source's generator (step d: on sources 2 to N it is the source's
// whole picture, its clip layer idle), slots 1 to 3 are its effects, run in that order (step b).
// Slot 0 of source 1 is the FRONT video layer's generator (D130; the property's `layer-generators`): the picture of that
// layer, mixed or wiped with the other layer's through a fade. The front layer is the incoming one from the moment a
// fade starts, so a load, a clear or a value set then goes to the incoming program, and the outgoing layer's generator
// goes on as it was until the fade ends (or is cut), when it is taken off. With no fade there is one layer in use and this
// is what it always was. Which layer is looked at under app.lock, in the same look that stores the request, so a request is
// never split between two layers.
static const FxSlot *fx_answered_slot;
static long fx_wait_for;
static int fx_answered(void) { return fx_answered_slot->answered >= fx_wait_for; }

// The video layers of source index s: source 1's two, or source k's one (layer k).
static int source_layers(int s, int *first)
{
    *first = s == 0 ? 0 : s + 1;
    return s == 0 ? LAYERS : 1;
}

// A source's level goes with whether it has a program on: while it has, its layers' own brightness is 0 and the
// renderer draws the level after the programs; otherwise the layers have the level, as before (under layer_lock). The
// order keeps the level from ever being absent (the review of #167). The render thread draws a source's level while it
// has a program on OR while its layers still have 0 (`level_native`, main.c). A program that comes on is drawn with
// the level at once (for a moment the layers have it too: darker, never lighter), and the layers get 0 after. A
// program that goes off: the render thread goes on drawing the level until the layers have it back, and only then is
// level_native cleared (again a moment of both, never of none).
static void level_sync(int s)
{
    pthread_mutex_lock(&app.lock);
    int want = app.native[s], had = app.level_native[s];
    double level = app.level[s];
    if (want) app.level_native[s] = 1;
    pthread_mutex_unlock(&app.lock);
    if (want == had) return;
    double v = want ? 0.0 : level;
    int first, n = source_layers(s, &first);
    for (int i = first; i < first + n; i++) mpv_set_property(app.layer[i], "brightness", MPV_FORMAT_DOUBLE, &v);
    if (!want) {
        pthread_mutex_lock(&app.lock);
        app.level_native[s] = 0;
        pthread_mutex_unlock(&app.lock);
    }
    wake_render();
}

static pthread_mutex_t fx_lock = PTHREAD_MUTEX_INITIALIZER;     // one load or clear at a time (it waits on the render thread)

static void shader_command(int fd, const mpv_node *id, const mpv_node *cmd)
{
    int nargs = cmd->u.list->num;
    const char *what = arg_str(cmd, 1);
    const mpv_node *src = arg(cmd, 2), *slot = arg(cmd, 3);
    if (!what || !src || !slot || src->format != MPV_FORMAT_INT64 || slot->format != MPV_FORMAT_INT64 || src->u.int64 < 1
        || src->u.int64 > app.nsources || slot->u.int64 < 0 || slot->u.int64 >= FX_SLOTS) {
        reply(fd, id, "invalid parameter", NULL);
        return;
    }
    int si = (int)src->u.int64 - 1, k = (int)slot->u.int64;
    if (!strcmp(what, "set") && nargs == 5) {
        const mpv_node *m = arg(cmd, 4);
        if (m->format != MPV_FORMAT_NODE_MAP || m->u.list->num < 1 || m->u.list->num > FX_MAX_INPUTS + FXC_N) {
            reply(fd, id, "invalid parameter", NULL);
            return;
        }
        pthread_mutex_lock(&app.lock);
        FxSlot *s = si == 0 && k == 0 ? &app.gen[app.front] : &app.fx[si][k];
        // all or nothing: checked on a copy first
        FxSlot copy;
        memcpy(copy.val, s->val, sizeof copy.val);
        memcpy(copy.ctl, s->ctl, sizeof copy.ctl);
        copy.ninputs = s->ninputs;
        copy.reset_time = 0;
        int ok = s->on;
        for (int i = 0; ok && i < m->u.list->num; i++) ok = fx_set_value(&copy, m->u.list->keys[i], &m->u.list->values[i]) == 0;
        if (ok) {
            memcpy(s->val, copy.val, sizeof s->val);
            memcpy(s->ctl, copy.ctl, sizeof s->ctl);
            if (copy.reset_time) s->reset_time = 1;
            s->values_serial++;
        }
        pthread_mutex_unlock(&app.lock);
        if (ok) wake_render();
        reply(fd, id, ok ? "success" : "invalid parameter", NULL);
        return;
    }
    FxProg *p = NULL;
    if (!strcmp(what, "load") && nargs == 5 && arg_str(cmd, 4) && arg_str(cmd, 4)[0] == '/' && strlen(arg_str(cmd, 4)) < 4000) {
        char err[300] = "";
        if (fx_read(arg_str(cmd, 4), &p, err, sizeof err)) {
            LOG("mctl-shader: %s refused: %s", arg_str(cmd, 4), err);
            reply(fd, id, "invalid parameter", NULL);
            return;
        }
        if (fx_prog_kind(p) != (k == 0 ? FX_GENERATOR : FX_FILTER)) {
            fx_prog_free(p);
            reply(fd, id, "invalid parameter", NULL);       // a generator goes to slot 0, an effect to slot 1
            return;
        }
    } else if (!(!strcmp(what, "clear") && nargs == 4)) {
        reply(fd, id, "invalid parameter", NULL);
        return;
    }
    pthread_mutex_lock(&fx_lock);
    pthread_mutex_lock(&app.lock);
    FxSlot *s = si == 0 && k == 0 ? &app.gen[app.front] : &app.fx[si][k];
    fx_prog_free(s->pending);
    s->pending = p;
    // A clear already asked (end_fade's, for a layer that went out) stays: the render thread does it first and builds this
    // load after it, so a refused load cannot leave the old program running (the review of #239).
    if (!p) s->pending_clear = 1;
    long mine = ++s->asked;
    pthread_mutex_unlock(&app.lock);
    wake_render();
    pthread_mutex_lock(&app.lock);
    fx_answered_slot = s;
    fx_wait_for = mine;
    int done = wait_render(fx_answered, 3.0);
    char answer[sizeof s->answer];
    memcpy(answer, s->answer, sizeof answer);
    // the layer was ended while this load waited: the render thread answered the cut, not the load
    int ended = p && s->dropped >= mine;
    pthread_mutex_unlock(&app.lock);
    pthread_mutex_lock(&layer_lock);
    level_sync(si);
    pthread_mutex_unlock(&layer_lock);
    pthread_mutex_unlock(&fx_lock);
    if (!done) reply(fd, id, "the renderer did not build the program in time", NULL);
    else if (ended) reply(fd, id, "the layer was ended before the load took effect", NULL);
    else reply(fd, id, answer[0] ? answer : "success", NULL);
}

// ["mctl-fade-to-program", PATH, SECONDS, MOVE?]   (D130, slice 2; the property's `program-fades` says the renderer has it)
// The program file PATH (a generator, read by fx.c's reader as `mctl-shader load` reads it) is built into the IDLE layer's
// generator, that layer becomes the front, and the fade begins: the mix, or a wipe or a slide if MOVE names one (the
// panel's names, MOVE_LIST). Answered when the program is built (at most 3 s, as a load is): "success" once the fade is
// under way, or why not, and then nothing has changed on the screen except that a fade that was running has ended on
// its incoming side (D98, the rule for every load: the idle layer is the running fade's outgoing one and cannot be built
// into while it draws). The outgoing picture, a clip or a generator, plays on while the program builds, and the fade's
// clock starts at the program's first drawn frame (main.c), as a fade into a clip starts at the clip's first frame.
// With nothing on the screen (no clip, no generator in the front layer) there is nothing to fade from: the program is
// built into the front layer, a cut from black, as a clip is (D98). The outgoing clip's sound is taken off at the
// command (a program has none), and its last frame is kept if it ends in the fade.
// Lock order: fx_lock, then layer_lock (as mctl-shader's level_sync), so a load and this command never wait on each other.
// layer_lock is NOT held across the build (up to 3 s): a Stop, a load, a step in a list, a level or a crossfade from another
// client is served at once, and the player's 2 s timeout is not reached (the review of #240). `building` names the layer being
// built into; a command that ends a fade ends the build (end_fade), and this command finds that when it takes the lock again,
// re-checks, and answers "the layer was ended before the load took effect". fx_lock stays held: one load at a time.
static void fade_to_program(int fd, const mpv_node *id, const mpv_node *cmd)
{
    int nargs = cmd->u.list->num;
    const char *path = arg_str(cmd, 1);
    const mpv_node *secs = arg(cmd, 2);
    const char *word = nargs == 4 ? arg_str(cmd, 3) : NULL;
    const Move *move = NULL;
    for (int i = 0; word && i < MOVES; i++) if (!strcmp(word, MOVE_LIST[i].name)) move = &MOVE_LIST[i];
    double s = is_num(secs) ? num(secs) : -1;
    if (!path || path[0] != '/' || strlen(path) >= 4000 || !(s >= 0 && s <= FADE_MAX_SECONDS) || (nargs == 4 && !move)) {
        reply(fd, id, "invalid parameter", NULL);
        return;
    }
    FxProg *p = NULL;
    char err[300] = "";
    if (fx_read(path, &p, err, sizeof err)) {
        LOG("mctl-fade-to-program: %s refused: %s", path, err);
        reply(fd, id, "invalid parameter", NULL);
        return;
    }
    if (fx_prog_kind(p) != FX_GENERATOR) {
        fx_prog_free(p);
        reply(fd, id, "invalid parameter", NULL);       // an effect is not a picture
        return;
    }
    pthread_mutex_lock(&fx_lock);
    pthread_mutex_lock(&layer_lock);
    end_fade();
    int out = front_layer(), in = 1 - out;
    mpv_handle *O = app.layer[out];
    pthread_mutex_lock(&app.lock);
    int out_gen = app.gen[out].on;
    pthread_mutex_unlock(&app.lock);
    int idle = 0;
    int nothing = mpv_get_property(O, "idle-active", MPV_FORMAT_FLAG, &idle) >= 0 && idle && !out_gen;
    int target = nothing ? out : in;                    // the layer whose generator takes the program
    if (!nothing) {
        wait_for_stop(in);                              // the stop that ended the last fade there has run, as a crossfade waits
        set_str(app.layer[in], "pause", "no");          // a start is never paused (D175), as a crossfade's incoming layer
    }
    FxSlot *sl = &app.gen[target];
    pthread_mutex_lock(&app.lock);
    fx_prog_free(sl->pending);
    sl->pending = p;                                    // a clear asked first (end_fade's) stays and is done first (#239)
    long mine = ++sl->asked;
    pthread_mutex_unlock(&app.lock);
    building = target;
    pthread_mutex_unlock(&layer_lock);
    wake_render();
    pthread_mutex_lock(&app.lock);
    fx_answered_slot = sl;
    fx_wait_for = mine;
    int done = wait_render(fx_answered, 3.0);
    char answer[sizeof sl->answer];
    memcpy(answer, sl->answer, sizeof answer);
    pthread_mutex_unlock(&app.lock);
    pthread_mutex_lock(&layer_lock);
    pthread_mutex_lock(&app.lock);
    int cut = building != target;                       // a command ended the fade (and asked this program off) while it built
    building = -1;
    int ended = cut || sl->dropped >= mine;
    if (!done && !cut) {
        // never built in time: it must not appear later on a layer that is not the front (it would be there at the
        // next fade). Asked off, as end_fade asks a layer's generator off; a build that is under way is cleared after.
        fx_prog_free(sl->pending);
        sl->pending = NULL;
        sl->pending_clear = 1;
        sl->asked++;
    }
    pthread_mutex_unlock(&app.lock);
    if (!done || ended || answer[0]) {
        level_sync(0);
        pthread_mutex_unlock(&layer_lock);
        pthread_mutex_unlock(&fx_lock);
        if (cut) {
            wake_render();
            reply(fd, id, "the layer was ended before the load took effect", NULL);
        } else if (!done) {
            wake_render();
            reply(fd, id, "the renderer did not build the program in time", NULL);
        } else if (ended) {
            reply(fd, id, "the layer was ended before the load took effect", NULL);
        } else {
            reply(fd, id, answer, NULL);                // the GPU's words: nothing changed on the screen
        }
        return;
    }
    if (nothing) {
        set_str(O, "pause", "no");                      // the cut from black starts playing (D175), as a crossfade's does
        pthread_mutex_lock(&app.lock);
        app.program_fades++;
        app.fades_from_nothing++;
        app.fade.move = move;                           // `fade-kind` says this cut's kind
        app.fade.steps = 0;
        pthread_mutex_unlock(&app.lock);
        level_sync(0);
        pthread_mutex_unlock(&layer_lock);
        pthread_mutex_unlock(&fx_lock);
        reply(fd, id, "success", NULL);
        return;
    }
    // the outgoing clip keeps its last frame if it ends during the fade, and its sound stops at the command
    set_str(O, "keep-open", "yes");
    int ro = set_str(O, "aid", "no");
    if (ro < 0) LOG("ipc: mctl-fade-to-program: the outgoing clip's sound could not be taken off: %s", mpv_error_string(ro));
    pthread_mutex_lock(&app.lock);
    app.fade.phase = FADE_WAITING;
    app.fade.seconds = s;
    app.fade.asked = now_s();
    app.fade.progress = 0.0;
    app.fade.base_starts = __atomic_load_n(&app.starts[in], __ATOMIC_ACQUIRE);
    app.fade.move = move;
    app.fade.steps = 0;
    app.fade.program = 1;
    app.fades++;
    app.program_fades++;
    __atomic_store_n(&app.front, in, __ATOMIC_RELEASE);
    pthread_mutex_unlock(&app.lock);
    level_sync(0);
    pthread_mutex_unlock(&layer_lock);
    pthread_mutex_unlock(&fx_lock);
    wake_render();
    reply(fd, id, "success", NULL);
}

// get_property mctl-shaders: one map a slot, source 1's first (slots 0 to 3), then each other source's.
static void shaders_property(int fd, const mpv_node *id)
{
    static const char *const keys[] = { "source", "slot", "kind", "state", "time", "runs", "drops", "inputs", "rebuilds", "width", "height", "path" };
    enum { NK = sizeof keys / sizeof keys[0] };
    enum { NI = MAX_SOURCES * FX_SLOTS };
    static __thread mpv_node vals[NI][NK];
    static __thread mpv_node_list lists[NI];
    static __thread mpv_node items[NI];
    static __thread char states[NI][160], paths[NI][1024];
    int ni = app.nsources * FX_SLOTS;
    pthread_mutex_lock(&app.lock);
    for (int i = 0; i < ni; i++) {
        int si = i / FX_SLOTS, k = i % FX_SLOTS;
        const FxSlot *s = si == 0 && k == 0 ? &app.gen[app.front] : &app.fx[si][k];     // source 1's slot 0: the front layer's
        snprintf(states[i], sizeof states[i], "%s", s->on ? s->state : "off");
        snprintf(paths[i], sizeof paths[i], "%s", s->on ? s->path : "");
        int w = s->w, h = s->h;
        mpv_node v[NK] = { node_int(si + 1), node_int(k), node_str(!s->on ? "" : s->kind == FX_GENERATOR ? "generator" : "filter"),
                           node_str(states[i]), node_dbl(s->time), node_int(s->runs), node_int(s->drops), node_int(s->on ? s->ninputs : 0),
                           node_int(s->rebuilds), node_int(s->on ? w : 0), node_int(s->on ? h : 0), node_str(paths[i]) };
        memcpy(vals[i], v, sizeof v);
        lists[i] = (mpv_node_list){ .num = NK, .values = vals[i], .keys = (char **)keys };
        items[i].format = MPV_FORMAT_NODE_MAP;
        items[i].u.list = &lists[i];
    }
    pthread_mutex_unlock(&app.lock);
    mpv_node_list list = { .num = ni, .values = items };
    mpv_node d = { .format = MPV_FORMAT_NODE_ARRAY };
    d.u.list = &list;
    reply(fd, id, "success", &d);
}

// screenshot-to-file while a program is on: the renderer's own picture. The render thread reads it back (main.c,
// native_shot); this client's thread encodes it and writes the file, so the screen never waits for an encoder (the
// review of #167). One screenshot at a time: two clients never take each other's picture.
static pthread_mutex_t shot_lock = PTHREAD_MUTEX_INITIALIZER;
static int shot_want;
static int shot_taken(void) { return app.shot.done_serial == shot_want; }

// The file the panel names (and has made, in its own folder): written over, never through a link, never a FIFO or a
// device (opened without waiting, checked to be a regular file, then emptied).
static int shot_write(const char *path, const unsigned char *rgba, int w, int h, int jpeg, int quality)
{
    unsigned char *rgb = malloc((size_t)w * (size_t)h * 3);
    if (!rgb) return -1;
    for (int y = 0; y < h; y++) {               // top row first: the pass drew the picture's top at the last GL row
        const unsigned char *s = rgba + (size_t)(h - 1 - y) * (size_t)w * 4;
        unsigned char *d = rgb + (size_t)y * (size_t)w * 3;
        for (int x = 0; x < w; x++) { d[x * 3] = s[x * 4]; d[x * 3 + 1] = s[x * 4 + 1]; d[x * 3 + 2] = s[x * 4 + 2]; }
    }
    int r = -1;
    int fd = open(path, O_WRONLY | O_CREAT | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC, 0640);
    struct stat st;
    if (fd < 0) LOG("screenshot: %s: %s", path, strerror(errno));
    else if (fstat(fd, &st) || !S_ISREG(st.st_mode)) LOG("screenshot: %s is not a file", path);
    else if (ftruncate(fd, 0)) LOG("screenshot: %s: %s", path, strerror(errno));
    else r = jpeg ? still_jpeg(fd, rgb, w, h, quality) : still_png(fd, rgb, w, h);
    if (fd >= 0 && close(fd)) r = -1;
    free(rgb);
    return r;
}

// The third word "mctl-screen" asks for the whole final picture at the screen's size, program or no program: libmpv's own
// window is the inside size and has no mapping in it, and a transition's still must be the screen (mctl/transitions.py).
static int native_screenshot(int fd, const mpv_node *id, const char *path, const char *kind)
{
    pthread_mutex_lock(&app.lock);
    int on = app.native[0];
    pthread_mutex_unlock(&app.lock);
    int screen = !strcmp(kind, "mctl-screen");
    if (!on && !screen) return 0;
    size_t n = strlen(path);
    int jpeg = (n > 4 && !strcasecmp(path + n - 4, ".jpg")) || (n > 5 && !strcasecmp(path + n - 5, ".jpeg"));
    int png = n > 4 && !strcasecmp(path + n - 4, ".png");
    if ((!jpeg && !png) || n > 4000) { reply(fd, id, "invalid parameter", NULL); return 1; }
    int64_t q = 90;
    if (mpv_get_property(front_handle(), "screenshot-jpeg-quality", MPV_FORMAT_INT64, &q) < 0) q = 90;
    pthread_mutex_lock(&shot_lock);
    pthread_mutex_lock(&app.lock);
    app.shot.kind = screen ? 2 : strcmp(kind, "video") != 0;
    shot_want = ++app.shot.serial;
    pthread_mutex_unlock(&app.lock);
    wake_render();
    pthread_mutex_lock(&app.lock);
    int done = wait_render(shot_taken, 5.0);
    unsigned char *rgba = done ? app.shot.rgba : NULL;
    int w = app.shot.w, h = app.shot.h;
    if (done) app.shot.rgba = NULL;
    pthread_mutex_unlock(&app.lock);
    int r = rgba ? shot_write(path, rgba, w, h, jpeg, (int)q) : -1;
    free(rgba);
    pthread_mutex_unlock(&shot_lock);
    reply(fd, id, r == 0 ? "success" : "error running command", NULL);
    return 1;
}

static void get_property(int fd, const mpv_node *id, const char *name)
{
    mpv_node d;
    if (!strcmp(name, "pid")) { d = node_int(app.pid); reply(fd, id, "success", &d); return; }
    if (!strcmp(name, "current-vo")) {
        d = node_str(app.screen_open ? "mctl-render" : "");
        if (!app.screen_open) { reply(fd, id, "property unavailable", NULL); return; }
        reply(fd, id, "success", &d);
        return;
    }
    if (!strcmp(name, "osd-width") || !strcmp(name, "display-width")) { d = node_int(app.out_w); reply(fd, id, "success", &d); return; }
    if (!strcmp(name, "osd-height") || !strcmp(name, "display-height")) { d = node_int(app.out_h); reply(fd, id, "success", &d); return; }
    if (!strcmp(name, "display-fps")) { d = node_dbl(app.out_hz); reply(fd, id, "success", &d); return; }
    if (!strcmp(name, "glsl-shaders")) {
        mpv_node items[MAX_SHADERS];
        pthread_mutex_lock(&app.lock);
        int nn = app.nshaders;
        char *copies[MAX_SHADERS];
        for (int i = 0; i < nn; i++) copies[i] = strdup(app.shaders[i] ? app.shaders[i] : "");
        pthread_mutex_unlock(&app.lock);
        for (int i = 0; i < nn; i++) items[i] = node_str(copies[i] ? copies[i] : "");
        mpv_node_list list = { .num = nn, .values = items };
        d.format = MPV_FORMAT_NODE_ARRAY;
        d.u.list = &list;
        reply(fd, id, "success", &d);
        for (int i = 0; i < nn; i++) free(copies[i]);
        return;
    }
    if (!strcmp(name, "osd-dimensions")) {
        // the output's size, with the video layer's margins taken from the internal size to the output's
        double sx = (double)app.out_w / app.in_w, sy = (double)app.out_h / app.in_h;
        mpv_node vid;
        int have = mpv_get_property(front_handle(), "osd-dimensions", MPV_FORMAT_NODE, &vid) >= 0;
        static const char *const keys[] = { "w", "h", "par", "aspect", "mt", "mb", "ml", "mr" };
        mpv_node vals[8];
        for (int i = 0; i < 8; i++) {
            const mpv_node *v = have ? node_map_get(&vid, keys[i]) : NULL;
            double x = v && is_num(v) ? num(v) : 0;
            if (i == 0) vals[i] = node_int(app.out_w);
            else if (i == 1) vals[i] = node_int(app.out_h);
            else if (i == 2) vals[i] = node_dbl(v ? x : 1.0);
            else if (i == 3) vals[i] = node_dbl((double)app.out_w / app.out_h);
            else vals[i] = node_int((int64_t)(x * (i < 6 ? sy : sx) + 0.5));
        }
        mpv_node_list list = { .num = 8, .values = vals, .keys = (char **)keys };
        d.format = MPV_FORMAT_NODE_MAP;
        d.u.list = &list;
        reply(fd, id, "success", &d);
        if (have) mpv_free_node_contents(&vid);
        return;
    }
    if (!strcmp(name, "mctl-sources")) { sources_property(fd, id); return; }
    if (!strcmp(name, "mctl-heap")) { heap_property(fd, id); return; }
    if (!strcmp(name, "mctl-shaders")) { shaders_property(fd, id); return; }
    if (!strcmp(name, "mctl-graphics")) { graphics_property(fd, id); return; }
    pthread_mutex_lock(&app.lock);
    int level_native = app.level_native[0];
    double level = app.level[0];
    long fx_drops = app.fx_drops;      // a total that only rises: no jump as programs go on and off
    pthread_mutex_unlock(&app.lock);
    if (level_native && !strcmp(name, "brightness")) { d = node_dbl(level); reply(fd, id, "success", &d); return; }
    if (fx_drops && !strcmp(name, "frame-drop-count")) {
        // a generator's late frames count as dropped frames while it is on (the guard reads this, D106)
        int64_t v = 0;
        mpv_get_property(front_handle(), name, MPV_FORMAT_INT64, &v);
        d = node_int(v + fx_drops);
        reply(fd, id, "success", &d);
        return;
    }
#ifdef NXLX_RENDER_TEST_HOOKS
    if (!strcmp(name, "mctl-test-blank")) {
        d = node_int(__atomic_load_n(&app.blank_draws, __ATOMIC_RELAXED));
        reply(fd, id, "success", &d);
        return;
    }
#endif
    if (!strcmp(name, "mctl-render")) {
        pthread_mutex_lock(&app.lock);
        char state[sizeof app.hook_state];
        memcpy(state, app.hook_state, sizeof state);
        // Nothing here asks libmpv: this is read to time the flips (tests/test_mctl_render.py, PaceTest), and a question
        // to a core sent after the counters were taken let the answer leave late with old counts (CI, mpv 0.37 and
        // 0.40: 63 flips a second measured on a clock of 60). The other layer's idleness comes from its event thread.
        long flips = app.flips, missed = app.missed, drawn = app.drawn, fences = app.fences, freed = app.fences_freed;
        long back = app.back_drawn, fades = app.fades, done = app.fades_done, cut = app.fades_cut;
        long nothing = app.fades_from_nothing, held = app.sound_held, pfades = app.program_fades;
        double passes_rate = app.fx_passes_rate;
        int osd = app.overlays != 0 || app.osd_ass != 0 || now_s() < app.text_until;
        int phase = app.fade.phase, front = app.front;
        double progress = app.fade.progress, seconds = app.fade.seconds;
        const char *kind = app.fade.move ? app.fade.move->name : "crossfade";   // a constant: it may be read after the lock
        long steps = app.fade.steps;
        int back_idle = __atomic_load_n(&app.idle[1 - front], __ATOMIC_ACQUIRE);      // nothing loaded: it costs nothing
        // how much the box is drawing (D108): the sources that play, their programs, and the mapping
        long load = app.hook_state[0] == 'o' && app.hook_state[1] == 'n';
        for (int s = 0; s < app.nsources; s++) {
            load += !__atomic_load_n(&app.idle[s == 0 ? front : s + 1], __ATOMIC_ACQUIRE);
            for (int k = 0; k < FX_SLOTS; k++) load += app.fx[s][k].on != 0;
        }
        for (int l = 0; l < LAYERS; l++) load += app.gen[l].on != 0;     // source 1's generators, one for each layer (D130)
        char final_why[sizeof app.final_why];
        memcpy(final_why, app.final_why, sizeof final_why);
        pthread_mutex_unlock(&app.lock);
        static const char *const PHASES[] = { "off", "waiting", "running" };
        static const char *const keys[] = { "version", "internal-width", "internal-height", "output-width", "output-height",
                                            "output-fps", "flips", "drawn", "missed-vblanks", "mapping", "text-layer", "hwdec",
                                            "gl-fences", "gl-fences-freed", "layers", "front", "fade", "fade-progress",
                                            "fade-seconds", "fades", "fades-done", "fades-cut", "back-drawn", "gl-objects",
                                            "back-idle", "fades-from-nothing", "sound-held", "sources", "shaders", "fx-fps",
                                            "fx-gl-objects", "fx-passes", "fx-passes-per-second", "load", "final-lines",
                                            "final-switches", "final-why", "moves", "fade-kind", "fade-steps", "layer-generators", "program-fades",
                                            "graphics", "graphics-side", "osd-overlay" };
        mpv_node vals[45] = { node_str(MCTL_VERSION), node_int(app.in_w), node_int(app.in_h), node_int(app.out_w), node_int(app.out_h),
                              node_dbl(app.out_hz), node_int(flips), node_int(drawn), node_int(missed), node_str(state),
                              { .format = MPV_FORMAT_FLAG }, node_str(app.cfg->hwdec), node_int(fences), node_int(freed),
                              node_int(LAYERS), node_int(front), node_str(PHASES[phase]), node_dbl(progress), node_dbl(seconds),
                              node_int(fades), node_int(done), node_int(cut), node_int(back),
                              node_int(__atomic_load_n(&app.gl_objects, __ATOMIC_RELAXED)), { .format = MPV_FORMAT_FLAG },
                              node_int(nothing), node_int(held), node_int(app.nsources), node_int(FX_SLOTS),
                              node_int((int64_t)app.fx_fps), node_int(__atomic_load_n(&app.fx_gl, __ATOMIC_RELAXED)),
                              node_int(__atomic_load_n(&app.fx_passes, __ATOMIC_RELAXED)), node_dbl(passes_rate), node_int(load),
                              node_int(__atomic_load_n(&app.final_lines, __ATOMIC_ACQUIRE)),
                              node_int(__atomic_load_n(&app.final_switches, __ATOMIC_RELAXED)), node_str(final_why),
                              { .format = MPV_FORMAT_FLAG }, node_str(kind), node_int(steps), { .format = MPV_FORMAT_FLAG }, node_int(pfades),
                              node_int(GFX_SLOTS), node_int(gfx_side_max()), { .format = MPV_FORMAT_FLAG } };
        vals[10].u.flag = osd;
        vals[24].u.flag = back_idle;
        vals[37].u.flag = 1;                // wipes and slides are drawn here (D111): the panel asks this once per process
        vals[40].u.flag = 1;                // source 1's layers each hold a generator (D130): asked once per process too
        vals[44].u.flag = 1;                // osd-overlay is on the list (0.12.0): the panel's stats overlay asks this once
        mpv_node_list list = { .num = 45, .values = vals, .keys = (char **)keys };
        d.format = MPV_FORMAT_NODE_MAP;
        d.u.list = &list;
        reply(fd, id, "success", &d);
        return;
    }
    // everything else is read from the video layer on the screen (a read changes nothing)
    mpv_node res;
    int r = mpv_get_property(front_handle(), name, MPV_FORMAT_NODE, &res);
    if (r < 0) { reply(fd, id, mpv_error_string(r), NULL); return; }
    reply(fd, id, "success", &res);
    mpv_free_node_contents(&res);
}

// An overlay file is mmapped by mpv for offset + h * stride bytes without a look at its size, and a file
// shorter than that kills this process with SIGBUS. So: a regular file (not a link, FIFO, directory or
// device), big enough, and a size of picture that is sane. Anything else is refused as mpv would refuse it.
#define OVERLAY_MAX_SIDE 8192.0
#define OSD_OVERLAY_TEXT_MAX 4096        // an osd-overlay's text (the stats overlay's is under 600 bytes)
static int overlay_file_ok(const char *path, const mpv_node *off, const mpv_node *w, const mpv_node *h, const mpv_node *stride)
{
    double o = num(off), ww = num(w), hh = num(h), st = num(stride);
    if (!(o >= 0 && o <= 4294967296.0) || !(ww >= 1 && ww <= OVERLAY_MAX_SIDE) || !(hh >= 1 && hh <= OVERLAY_MAX_SIDE)
        || !(st >= ww * 4 && st <= OVERLAY_MAX_SIDE * 4))
        return 0;
    int fd = open(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
    if (fd < 0) return 0;
    struct stat sb;
    int ok = fstat(fd, &sb) == 0 && S_ISREG(sb.st_mode) && (double)sb.st_size >= o + hh * st;
    close(fd);
    return ok;
}

static void capture(int fd, const mpv_node *id, const char *path)
{
    if (!path || path[0] != '/' || strlen(path) > 4000) { reply(fd, id, "invalid parameter", NULL); return; }
    pthread_mutex_lock(&app.lock);
    free(app.capture_path);
    app.capture_path = strdup(path);
    app.capture_serial++;
    pthread_mutex_unlock(&app.lock);
    wake_render();
    pthread_mutex_lock(&app.lock);
    int done = wait_render(capture_taken, 5.0);
    int result = app.capture_result;
    pthread_mutex_unlock(&app.lock);
    reply(fd, id, done && result == 0 ? "success" : "error running command", NULL);
}

// set_property brightness: the panel's level (D95, D98, D101). Kept here as well (D106): while a program of the
// renderer's is on, source 1's layers keep brightness 0 and the renderer draws the level after the programs; the
// other sources get it as before.
static void set_level(int fd, const mpv_node *id, const mpv_node *v)
{
    if (!is_num(v) || !(num(v) >= -100 && num(v) <= 100)) {
        // mpv's own answer for a value it cannot take (a word, a number out of range)
        int r = mpv_set_property(front_handle(), "brightness", MPV_FORMAT_NODE, (void *)v);
        reply(fd, id, r < 0 ? mpv_error_string(r) : "success", NULL);
        return;
    }
    pthread_mutex_lock(&layer_lock);
    pthread_mutex_lock(&app.lock);
    int native[MAX_SOURCES];
    for (int s = 0; s < app.nsources; s++) native[s] = app.level_native[s];
    pthread_mutex_unlock(&app.lock);
    // Each source's layers get the level unless the source has a program on (its layers then keep 0 and the
    // renderer draws the level): set once, so a Blackout is never drawn twice for a moment (the review of #168).
    int r = 0;
    if (!native[0]) {
        int f = front_layer();
        r = mpv_set_property(app.layer[f], "brightness", MPV_FORMAT_NODE, (void *)v);
        if (r >= 0) mpv_set_property(app.layer[1 - f], "brightness", MPV_FORMAT_NODE, (void *)v);
    }
    if (r >= 0) {
        for (int s = 1; s < app.nsources; s++)
            if (!native[s]) mpv_set_property(app.layer[s + 1], "brightness", MPV_FORMAT_NODE, (void *)v);
        pthread_mutex_lock(&app.lock);
        for (int s = 0; s < app.nsources; s++) app.level[s] = num(v);     // the panel's level reaches every source (D101)
        pthread_mutex_unlock(&app.lock);
    }
    pthread_mutex_unlock(&layer_lock);
    wake_render();
    reply(fd, id, r < 0 ? mpv_error_string(r) : "success", NULL);
}

// ["mctl-final", "full" | 720]: the size of the final pass from the next frame on (D108); the supervisor's rule asks it
// (mctl/renderer.py). Nothing else changes: the screen's size, the surfaces and the sizes this socket reports stay.
// Refused where the scaler cannot be used: mctl-render reports why (final-why). The look at final_why and the store are
// one step under app.lock, as final_refused writes it there before it clears the wish: a word that comes after a refusal
// never brings the small frame back, so "said once, then full for good" holds.
static void final_command(int fd, const mpv_node *id, const mpv_node *v)
{
    int full = v->format == MPV_FORMAT_STRING && !strcmp(v->u.string, "full");
    int small = v->format == MPV_FORMAT_INT64 && v->u.int64 == FINAL_LINES;
    if ((!full && !small) || !out_final_usable()) { reply(fd, id, "invalid parameter", NULL); return; }
    pthread_mutex_lock(&app.lock);
    int refused = app.final_why[0] != 0;
    if (!refused) __atomic_store_n(&app.final_want, full ? 0 : FINAL_LINES, __ATOMIC_RELEASE);
    pthread_mutex_unlock(&app.lock);
    if (refused) { reply(fd, id, "invalid parameter", NULL); return; }
    wake_render();
    reply(fd, id, "success", NULL);
}

static void handle(int fd, const char *line, size_t len)
{
    // a program came on or went off after its client stopped waiting (a slow build): the level follows it now
    if (__atomic_exchange_n(&app.level_resync, 0, __ATOMIC_ACQ_REL)) {
        pthread_mutex_lock(&layer_lock);
        for (int s = 0; s < app.nsources; s++) level_sync(s);
        pthread_mutex_unlock(&layer_lock);
    }
    mpv_node req;
    if (json_parse(line, len, &req) || req.format != MPV_FORMAT_NODE_MAP) {
        if (req.format != MPV_FORMAT_NONE) json_free(&req);
        reply(fd, NULL, "invalid parameter", NULL);
        return;
    }
    const mpv_node *id = node_map_get(&req, "request_id");
    const mpv_node *cmd = node_map_get(&req, "command");
    if (id && id->format != MPV_FORMAT_INT64) id = NULL;
    if (!cmd || cmd->format != MPV_FORMAT_NODE_ARRAY || cmd->u.list->num < 1 || !arg_str(cmd, 0)) {
        reply(fd, id, "invalid parameter", NULL);
        json_free(&req);
        return;
    }
    const char *name = arg_str(cmd, 0);
    int nargs = cmd->u.list->num;
    if (app.cfg->verbose) LOG("ipc: %s", name);

    if (!strcmp(name, "get_property") && nargs == 2 && arg_str(cmd, 1)) {
        get_property(fd, id, arg_str(cmd, 1));
    } else if (!strcmp(name, "set_property") && nargs == 3 && arg_str(cmd, 1)) {
        const char *prop = arg_str(cmd, 1);
        if (!strcmp(prop, "glsl-shaders")) set_shaders(fd, id, arg(cmd, 2));
        else if (!strcmp(prop, "brightness")) set_level(fd, id, arg(cmd, 2));
        else if (in_list(MIRRORED, prop)) {
            int r = set_both(prop, arg(cmd, 2));
            reply(fd, id, r < 0 ? mpv_error_string(r) : "success", NULL);
        } else if (in_list(SETTABLE, prop)) {
            int r = !strcmp(prop, "end") ? set_end(front_handle(), arg(cmd, 2))
                                         : mpv_set_property(front_handle(), prop, MPV_FORMAT_NODE, (void *)arg(cmd, 2));
            reply(fd, id, r < 0 ? mpv_error_string(r) : "success", NULL);
        } else {
            LOG("ipc: set_property %s is not on the list", prop);
            reply(fd, id, "property not found", NULL);
        }
    } else if (!strcmp(name, "loadfile") && nargs >= 2 && nargs <= 5 && arg_str(cmd, 1)) {
        static const char *const flags[] = { "replace", "append", "append-play", "insert-next", "insert-next-play", NULL };
        int ok = 1;
        if (nargs >= 3) ok = arg_str(cmd, 2) && in_list(flags, arg_str(cmd, 2));
        if (ok && nargs >= 4) {
            const mpv_node *a = arg(cmd, 3);
            ok = a->format == MPV_FORMAT_INT64 || (a->format == MPV_FORMAT_STRING && load_options_ok(a->u.string));
        }
        if (ok && nargs == 5) ok = arg_str(cmd, 4) && load_options_ok(arg_str(cmd, 4));
        // a load that replaces what the front plays ends a crossfade first; one appended to its list does not
        int replaces = nargs < 3 || !arg_str(cmd, 2) || !strcmp(arg_str(cmd, 2), "replace");
        if (ok) forward_front(fd, id, cmd, replaces, 1);
        else reply(fd, id, "invalid parameter", NULL);
    } else if (!strcmp(name, "mctl-shader") && nargs >= 4 && nargs <= 5) {
        shader_command(fd, id, cmd);
    } else if (!strcmp(name, "mctl-graphic") && nargs >= 3 && nargs <= 7) {
        graphic_command(fd, id, cmd);
    } else if (!strcmp(name, "mctl-source") && nargs >= 3) {
        source_command(fd, id, cmd);
    } else if (!strcmp(name, "mctl-crossfade") && nargs >= 3 && nargs <= 5) {
        crossfade(fd, id, cmd);
    } else if (!strcmp(name, "mctl-fade-to-program") && nargs >= 3 && nargs <= 4) {
        fade_to_program(fd, id, cmd);
    } else if ((!strcmp(name, "stop") || !strcmp(name, "playlist-shuffle")) && nargs == 1) {
        forward_front(fd, id, cmd, !strcmp(name, "stop"), 0);
    } else if ((!strcmp(name, "playlist-next") || !strcmp(name, "playlist-prev")) && nargs <= 2) {
        const char *f = nargs == 2 ? arg_str(cmd, 1) : "weak";
        if (f && (!strcmp(f, "weak") || !strcmp(f, "force"))) forward_front(fd, id, cmd, 1, 1);
        else reply(fd, id, "invalid parameter", NULL);
    } else if (!strcmp(name, "seek") && nargs >= 2 && nargs <= 3 && is_num(arg(cmd, 1))) {
        if (nargs == 2 || (arg_str(cmd, 2) && seek_flags_ok(arg_str(cmd, 2)))) forward(fd, id, front_handle(), cmd);
        else reply(fd, id, "invalid parameter", NULL);
    } else if (!strcmp(name, "add") && nargs == 3 && arg_str(cmd, 1) && !strcmp(arg_str(cmd, 1), "volume") && is_num(arg(cmd, 2))) {
        // on the front, and the volume it gives is then the other layer's too (MIRRORED)
        mpv_node res;
        int r = mpv_command_node(front_handle(), (mpv_node *)cmd, &res);
        if (r >= 0) {
            mpv_free_node_contents(&res);
            double v;
            if (mpv_get_property(front_handle(), "volume", MPV_FORMAT_DOUBLE, &v) >= 0)
                mpv_set_property(app.layer[1 - front_layer()], "volume", MPV_FORMAT_DOUBLE, &v);
        }
        reply(fd, id, r < 0 ? mpv_error_string(r) : "success", NULL);
    } else if (!strcmp(name, "vf") && nargs == 3 && arg_str(cmd, 1) && arg_str(cmd, 2)) {
        const char *op = arg_str(cmd, 1), *what = arg_str(cmd, 2);
        int ok = (!strcmp(op, "add") && (!strcmp(what, "@mctlfliph:hflip") || !strcmp(what, "@mctlflipv:vflip")))
                 || (!strcmp(op, "remove") && (!strcmp(what, "@mctlfliph") || !strcmp(what, "@mctlflipv")));
        if (ok) {
            mpv_node res;
            int r = command_both(cmd, &res);          // a flip is how the picture looks: both layers (MIRRORED)
            if (r >= 0) mpv_free_node_contents(&res);
            reply(fd, id, r < 0 ? mpv_error_string(r) : "success", NULL);
        } else {
            reply(fd, id, "invalid parameter", NULL);
        }
    } else if (!strcmp(name, "screenshot-to-file") && (nargs == 2 || nargs == 3) && arg_str(cmd, 1) && arg_str(cmd, 1)[0] == '/') {
        const char *f = nargs == 3 ? arg_str(cmd, 2) : "subtitles";
        if (f && (!strcmp(f, "video") || !strcmp(f, "window") || !strcmp(f, "subtitles") || !strcmp(f, "mctl-screen"))) {
            if (!native_screenshot(fd, id, arg_str(cmd, 1), f)) forward(fd, id, front_handle(), cmd);
        }
        else reply(fd, id, "invalid parameter", NULL);
    } else if (!strcmp(name, "overlay-add") && (nargs == 10 || nargs == 12)) {
        // id, x, y, file, offset, fmt, w, h, stride[, dw, dh]: a file by its path only (mpv's "@fd" and "&addr"
        // forms name memory or a descriptor of this process, never allowed here)
        const mpv_node *oid = arg(cmd, 1);
        const char *file = arg_str(cmd, 4), *fmt = arg_str(cmd, 6);
        int ok = oid->format == MPV_FORMAT_INT64 && oid->u.int64 >= 0 && oid->u.int64 < 64 && file && file[0] == '/' && fmt
                 && !strcmp(fmt, "bgra");
        for (int i = 2; ok && i < nargs; i++)
            if (i != 4 && i != 6) ok = is_num(arg(cmd, i));
        if (ok) ok = overlay_file_ok(file, arg(cmd, 5), arg(cmd, 7), arg(cmd, 8), arg(cmd, 9));
        if (!ok) {
            reply(fd, id, "invalid parameter", NULL);
        } else {
            mpv_node res;
            int r = mpv_command_node(app.osd, (mpv_node *)cmd, &res);
            if (r >= 0) {
                mpv_free_node_contents(&res);
                pthread_mutex_lock(&app.lock);
                app.overlays |= 1ull << oid->u.int64;
                pthread_mutex_unlock(&app.lock);
                wake_render();
            }
            reply(fd, id, r < 0 ? mpv_error_string(r) : "success", NULL);
        }
    } else if (!strcmp(name, "overlay-remove") && nargs == 2) {
        const mpv_node *oid = arg(cmd, 1);
        if (oid->format != MPV_FORMAT_INT64 || oid->u.int64 < 0 || oid->u.int64 >= 64) {
            reply(fd, id, "invalid parameter", NULL);
        } else {
            mpv_node res;
            int r = mpv_command_node(app.osd, (mpv_node *)cmd, &res);
            if (r >= 0) mpv_free_node_contents(&res);
            pthread_mutex_lock(&app.lock);
            app.overlays &= ~(1ull << oid->u.int64);
            pthread_mutex_unlock(&app.lock);
            wake_render();
            reply(fd, id, r < 0 ? mpv_error_string(r) : "success", NULL);
        }
    } else if (!strcmp(name, "osd-overlay") && nargs >= 3 && nargs <= 8) {
        // The panel's stats overlay (0.12.0): id, "ass-events" | "none", text[, res_x, res_y[, z[, hidden]]]. Drawn by the
        // text layer, like show-text but in its own slot of mpv's, so a PIN or a recovery code (show-text) is never
        // replaced by it. mpv's compute_bounds (a ninth word) is not on the list: it would send a reply made of mpv's data.
        const mpv_node *oid = arg(cmd, 1);
        const char *fmt = arg_str(cmd, 2), *text = arg_str(cmd, 3);
        int ok = oid->format == MPV_FORMAT_INT64 && oid->u.int64 >= 0 && oid->u.int64 < 64 && fmt
                 && (!strcmp(fmt, "ass-events") || !strcmp(fmt, "none"));
        int on = ok && !strcmp(fmt, "ass-events");
        if (ok && nargs >= 4 && !text) ok = 0;                       // the text is a string
        if (ok && on && !text) ok = 0;                               // and an overlay that is drawn has some
        if (ok && text && strlen(text) > OSD_OVERLAY_TEXT_MAX) ok = 0;
        for (int i = 4; ok && i <= 6 && i < nargs; i++) {            // res_x, res_y, z: numbers in a sane range
            double v = is_num(arg(cmd, i)) ? num(arg(cmd, i)) : -1e9;
            ok = i == 6 ? (v >= -1000 && v <= 1000) : (v >= 1 && v <= 8192);
        }
        if (ok && nargs == 8 && arg(cmd, 7)->format != MPV_FORMAT_FLAG) ok = 0;
        if (!ok) {
            reply(fd, id, "invalid parameter", NULL);
        } else {
            mpv_node res;
            int r = mpv_command_node(app.osd, (mpv_node *)cmd, &res);
            if (r >= 0) {
                mpv_free_node_contents(&res);
                pthread_mutex_lock(&app.lock);
                if (on) app.osd_ass |= 1ull << oid->u.int64;
                else app.osd_ass &= ~(1ull << oid->u.int64);
                pthread_mutex_unlock(&app.lock);
                wake_render();
            }
            reply(fd, id, r < 0 ? mpv_error_string(r) : "success", NULL);
        }
    } else if (!strcmp(name, "show-text") && nargs >= 2 && nargs <= 4 && arg_str(cmd, 1)) {
        double ms = nargs >= 3 && is_num(arg(cmd, 2)) ? num(arg(cmd, 2)) : -1;
        if (nargs >= 3 && !is_num(arg(cmd, 2))) { reply(fd, id, "invalid parameter", NULL); json_free(&req); return; }
        if (ms < 0) ms = 1000;                      // mpv's osd-duration
        mpv_node res;
        int r = mpv_command_node(app.osd, (mpv_node *)cmd, &res);
        if (r >= 0) {
            mpv_free_node_contents(&res);
            pthread_mutex_lock(&app.lock);
            app.text_until = arg_str(cmd, 1)[0] ? now_s() + ms / 1000.0 + 0.1 : now_s() + 0.1;
            pthread_mutex_unlock(&app.lock);
            wake_render();
        }
        reply(fd, id, r < 0 ? mpv_error_string(r) : "success", NULL);
    } else if (!strcmp(name, "mctl-capture") && nargs == 2) {
        capture(fd, id, arg_str(cmd, 1));
#ifdef NXLX_RENDER_TEST_HOOKS
    } else if (!strcmp(name, "mctl-test-buffer") && nargs == 2) {
        // the buffer as the plane gets it, corner and all: only a test can see the frame that goes out while it is small
        pthread_mutex_lock(&app.lock);
        app.capture_buffer = 1;
        pthread_mutex_unlock(&app.lock);
        capture(fd, id, arg_str(cmd, 1));
    } else if (!strcmp(name, "mctl-test-refuse") && nargs == 1) {
        out_test_refuse();
        reply(fd, id, "success", NULL);
#endif
    } else if (!strcmp(name, "mctl-final") && nargs == 2) {
        final_command(fd, id, arg(cmd, 1));
    } else if (!strcmp(name, "quit") && nargs <= 2) {
        reply(fd, id, "success", NULL);
        pthread_mutex_lock(&app.lock);
        app.quit = 1;
        app.exit_code = 0;
        pthread_cond_broadcast(&app.cond);
        pthread_mutex_unlock(&app.lock);
        wake_render();
    } else {
        LOG("ipc: %s is not on the list", name);
        reply(fd, id, "invalid parameter", NULL);
    }
    json_free(&req);
}

static int quitting(void)
{
    pthread_mutex_lock(&app.lock);
    int q = app.quit;
    pthread_mutex_unlock(&app.lock);
    return q;
}

// One client: its own line buffer, its own thread. It ends when the client goes, sends a line too long, sends
// nothing for IDLE_SECONDS, does not take an answer, or the program ends. Its socket is closed by the acceptor, which
// joins the thread first, so the number is never taken by another client while this one may still use it.
static void *client_thread(void *arg)
{
    Client *c = arg;
    char *buf = malloc(MAX_LINE + 1);
    size_t len = 0;
    double heard = now_s();
    while (buf && !t_send_failed && !quitting()) {
        struct pollfd pf = { c->fd, POLLIN, 0 };
        int r = poll(&pf, 1, 200);
        if (r < 0 && errno != EINTR) break;
        if (r <= 0) {
            if (now_s() - heard > IDLE_SECONDS) {
                if (app.cfg->verbose) LOG("ipc: a client sent nothing for %.0f seconds; it is dropped", IDLE_SECONDS);
                break;
            }
            continue;
        }
        ssize_t got = recv(c->fd, buf + len, MAX_LINE - len, 0);
        if (got == 0 || (got < 0 && errno != EINTR && errno != EAGAIN)) break;
        if (got < 0) continue;
        heard = now_s();
        len += (size_t)got;
        size_t start = 0;
        for (size_t i = 0; i < len && !t_send_failed; i++) {
            if (buf[i] != '\n') continue;
            if (i > start) handle(c->fd, buf + start, i - start);
            start = i + 1;
        }
        if (t_send_failed) break;
        if (start) {
            memmove(buf, buf + start, len - start);
            len -= start;
        }
        if (len >= MAX_LINE) {
            LOG("ipc: a line longer than %d bytes; the client is dropped", MAX_LINE);
            break;
        }
    }
    free(buf);
    shutdown(c->fd, SHUT_RDWR);         // the client hears the end now, not when the acceptor gets round to it
    __atomic_store_n(&c->finished, 1, __ATOMIC_RELEASE);
    return NULL;
}

static void reap(int all)
{
    for (int i = 0; i < MAX_CLIENTS; i++) {
        Client *c = &clients[i];
        if (c->fd < 0) continue;
        if (all) shutdown(c->fd, SHUT_RDWR);        // a thread in recv or send wakes at once
        else if (!__atomic_load_n(&c->finished, __ATOMIC_ACQUIRE)) continue;
        pthread_join(c->th, NULL);
        close(c->fd);
        c->fd = -1;
    }
}

// The acceptor: takes clients and gives each a thread; never runs a command itself.
void *ipc_thread(void *unused)
{
    (void)unused;
    pthread_attr_t attr;
    pthread_attr_init(&attr);
    pthread_attr_setstacksize(&attr, CLIENT_STACK);
    double said_full = -1e9, said_fds = -1e9;
    while (!quitting()) {
        reap(0);
        struct pollfd pf = { listen_fd, POLLIN, 0 };
        if (poll(&pf, 1, 200) <= 0) continue;
        int fd = accept4(listen_fd, NULL, NULL, SOCK_CLOEXEC);
        if (fd < 0) {
            if (errno == EMFILE || errno == ENFILE || errno == ENOBUFS || errno == ENOMEM) {
                // the connection stays queued; without a pause the poll above would turn at once, forever
                if (now_s() - said_fds > 10) { LOG("ipc: cannot take a client (%s)", strerror(errno)); said_fds = now_s(); }
                struct timespec ts = { 0, 50 * 1000 * 1000 };
                nanosleep(&ts, NULL);
            }
            continue;
        }
        int slot = -1;
        for (int i = 0; i < MAX_CLIENTS; i++)
            if (clients[i].fd < 0) { slot = i; break; }
        if (slot < 0) {
            if (now_s() - said_full > 10) { LOG("ipc: %d clients at once; one more is turned away", MAX_CLIENTS); said_full = now_s(); }
            close(fd);
            continue;
        }
        struct timeval tv = { SEND_SECONDS, 0 };    // a client that does not read its answers is not waited on
        setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof tv);
        Client *c = &clients[slot];
        c->fd = fd;
        c->finished = 0;
        if (pthread_create(&c->th, &attr, client_thread, c)) {
            LOG("ipc: no thread for a client");
            close(fd);
            c->fd = -1;
        }
    }
    reap(1);
    pthread_attr_destroy(&attr);
    __atomic_store_n(&ipc_done, 1, __ATOMIC_RELEASE);
    return NULL;
}
