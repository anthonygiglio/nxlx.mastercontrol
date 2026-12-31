# SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
# SPDX-License-Identifier: Apache-2.0
"""Two real nodes for tests/ui/next-handover.js: each a real panel over TLS with a certificate from one throwaway root,
its real Handover, Peers and Tickets and its peer listener, on 127.0.0.1 (node-01) and 127.0.0.2 (node-02). Two addresses,
not two ports of one, so that a browser sees two sites with cookies of their own, as with two nodes on a network. (Linux
answers on the whole of 127.0.0.0/8; a Mac needs 127.0.0.2 added to lo0.) Only discovery is made up: each node is told
where the other is. The player is the fake one of tests/test_server.py. Needs openssl.

Prints one JSON line {"a", "b": the addresses, "a_token", "b_token": an Owner's token at each}. Then it answers each line
on stdin with one JSON line, and ends when stdin closes:
  asked     every form and every opening of "/" that reached a node since the last time: {"node", "method", "path",
            "origin", "referer", "cookie": whether one came}
  operator  the fields of a hand-over form to node-02 for an Operator of node-01, for a page of node-02's own (see
            the confirm page in next-handover.js)"""
import json
import os
import shutil
import sys
import threading

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
from mctl import server  # noqa: E402
from mctl.ticket import proof_of  # noqa: E402
from tests.test_handover_api import FleetApiBase  # noqa: E402
from tests.test_handover_panel import FakeFleet, row  # noqa: E402
from tests.test_ticket import new_secret  # noqa: E402

IDS = {"node-01": "a" * 32, "node-02": "b" * 32}
asked = []


class Node(FleetApiBase):
    def runTest(self):
        pass

    def start(self, name, address, ca=None):
        self.setUp()
        self.name, self.id, self.address = name, IDS[name], address
        if ca:                                          # one root for both nodes
            shutil.rmtree(self.ca)
            shutil.copytree(ca, self.ca)
        self.box._addresses = lambda: [address]
        self.hv.describe = lambda: {"id": self.id, "name": name}
        node = self

        class Handler(server.make_handler(self.api, self.auth, host_names={"testbox.local"})):       # the real panel's files
            def note(self):
                asked.append({"node": node.name, "method": self.command, "path": self.path, "origin": self.headers.get("Origin"),
                              "referer": self.headers.get("Referer"), "cookie": bool(self.headers.get("Cookie"))})

            def do_GET(self):
                if self.path == "/":
                    self.note()
                super().do_GET()

            def do_POST(self):
                if self.path.startswith("/handover"):
                    self.note()
                super().do_POST()

            def log_message(self, *a):
                pass
        self.assertEqual(self.install(self.request_and_sign())[0], 200)
        self.panel = server.TlsServer((address, 0), Handler, self.box)
        self.panel_port = self.panel.server_address[1]
        self.box.port = self.panel_port
        self.peer_srv = server.PeerServer((address, 0), server.make_peer_handler(self.api), self.box)    # at this node's own address
        self.peer_port = self.peer_srv.server_address[1]
        threading.Thread(target=self.peer_srv.serve_forever, daemon=True).start()
        self.addCleanup(self.peer_srv.server_close)
        self.addCleanup(self.peer_srv.shutdown)
        self.origin = "https://%s:%d" % (address, self.panel_port)
        threading.Thread(target=self.panel.serve_forever, daemon=True).start()
        self.addCleanup(self.panel.server_close)
        self.addCleanup(self.panel.shutdown)
        self.hv.load()
        self.token, _device = self.device("Owner at " + name, "full")
        return self

    def device(self, name, role):
        token, device = self.auth._add_device(name, role)
        self.box.mark_secure(device["id"])
        return token, self.auth.device(device["id"])

    def operator_form(self, other):
        """An Operator's ticket to `other`, as if the page that asked for it were a page of `other`."""
        _token, device = self.device("Operator at " + self.name, "live")
        secret = new_secret()
        out = self.tickets.make(device, {"to": other.id, "proof": proof_of(secret)}, "%s:%d" % (self.address, self.panel_port))
        for entry in self.tickets._tickets.values():
            entry["origin"] = other.origin
        return {"ticket": out["ticket"], "secret": secret, "from": self.id}

    def knows(self, other):
        self.directory[other.id] = [(other.address, other.panel_port, other.name, other.peer_port)]
        self.api.fleet = FakeFleet([row(other.id, other.address, other.panel_port, name=other.name)])
        # The Nodes list opens no node on a loopback address, so it is told a private one. The form does not go there: it goes
        # to the address this node checked itself (the ticket's `action`).
        shown = [row(other.id, "10.0.0.2", other.panel_port, name=other.name)]
        self.api.fleet.view = lambda: {"self": {"id": self.id, "name": self.name}, "nodes": list(shown),
                                       "scanning": False, "error": None, "discovery": {"on": True}}


def main():
    a, b = Node(), Node()
    try:
        a.start("node-01", "127.0.0.1")
        b.start("node-02", "127.0.0.2", ca=a.ca)
        a.knows(b)
        b.knows(a)
        text, sig = a.sign_list(1, nodes=[{"id": n.id, "name": n.name, "key": n.hv.own_key(), "carry": "full"} for n in (a, b)])
        for n in (a, b):
            n.hv.take_list(text.encode(), sig)
        b.hv.set_accepting(True)
        print(json.dumps({"a": a.origin, "b": b.origin, "a_token": a.token, "b_token": b.token}), flush=True)
        for line in sys.stdin:
            if line.strip() == "operator":
                print(json.dumps(a.operator_form(b)), flush=True)
            else:
                print(json.dumps(asked), flush=True)
                del asked[:]
    finally:
        for n in (b, a):
            n.doCleanups()


if __name__ == "__main__":
    main()
