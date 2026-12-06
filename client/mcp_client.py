#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""Minimal MCP client for PageMCP, stdlib only.

Usage:
  python mcp_client.py list
  python mcp_client.py info
  python mcp_client.py call <tool> '<json args>'
  python mcp_client.py demo coffee|shop|wedding
"""
import json
import socket
import sys

HOST = "127.0.0.1"
PORT = 8766


class MCP:
    def __init__(self, host=HOST, port=PORT):
        self.sock = socket.create_connection((host, port), timeout=10)
        self.sock.settimeout(75)
        self.f = self.sock.makefile("rwb")
        self.next_id = 1

    def send(self, method, params=None, notification=False):
        msg = {"jsonrpc": "2.0", "method": method}
        if params is not None:
            msg["params"] = params
        if not notification:
            msg["id"] = self.next_id
            self.next_id += 1
        self.f.write((json.dumps(msg, ensure_ascii=False) + "\n").encode("utf-8"))
        self.f.flush()
        if notification:
            return None
        line = self.f.readline()
        if not line:
            raise RuntimeError("bridge closed the connection")
        return json.loads(line.decode("utf-8"))

    def call(self, name, args=None):
        resp = self.send("tools/call", {"name": name, "arguments": args or {}})
        if "error" in resp:
            raise RuntimeError(resp["error"])
        return resp.get("result", {})

    def tools(self):
        resp = self.send("tools/list", {})
        return resp.get("result", {}).get("tools", [])

    def close(self):
        try:
            self.f.close()
            self.sock.close()
        except Exception:
            pass


def print_tools(tools):
    print("tools (%d):" % len(tools))
    for t in tools:
        print("  - %s" % t["name"])
        if t.get("description"):
            print("      %s" % t["description"])


def call_and_print(mcp, name, args):
    result = mcp.call(name, args)
    payload = result.get("content", [{}])[0].get("text", "")
    try:
        data = json.loads(payload)
    except Exception:
        print(payload)
        return None
    print(json.dumps(data, ensure_ascii=False, indent=2))
    if isinstance(data, dict) and data.get("receipt"):
        verify = mcp.call("verify_receipt", {"receipt": data["receipt"]})
        print("verify:", verify.get("content", [{}])[0].get("text", ""))
    return data


DEMOS = {
    "coffee": {
        "values": {
            "name": "林小姐",
            "phone": "13800000000",
            "date": "2026-12-06",
            "time": "14:00",
            "guests": "2",
            "seat": "window",
            "notes": "靠窗，有一位不吃奶制品",
        }
    },
    "shop": {
        "values": {
            "name": "K",
            "phone": "13900000000",
            "date": "2026-12-13",
            "size": "M",
            "note": "想试 CARGO 002",
        }
    },
    "wedding": {
        "values": {"name": "阿青", "guests": "2", "attend": "yes", "note": "春天见"}
    },
}


def demo(kind):
    mcp = MCP()
    print("initialize:", json.dumps(mcp.send("initialize", {})["result"], ensure_ascii=False))
    mcp.send("notifications/initialized", {}, notification=True)

    print("\nwait_for_page...")
    mcp.call("wait_for_page", {"seconds": 15})

    tools = mcp.tools()
    print_tools(tools)

    print("\npage_info:")
    call_and_print(mcp, "page_info", {})

    submits = [t["name"] for t in tools if t["name"].startswith("submit_")]
    if not submits:
        print("no form tool found")
        return 1
    tool = submits[0]
    print("\nagent decides to call %s with %s" % (tool, json.dumps(DEMOS[kind]["values"], ensure_ascii=False)))
    call_and_print(mcp, tool, DEMOS[kind]["values"])
    mcp.close()
    return 0


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        return 2
    cmd = sys.argv[1]
    if cmd == "list":
        mcp = MCP()
        mcp.send("initialize", {})
        mcp.send("notifications/initialized", {}, notification=True)
        print_tools(mcp.tools())
        mcp.close()
        return 0
    if cmd == "info":
        mcp = MCP()
        mcp.send("initialize", {})
        mcp.send("notifications/initialized", {}, notification=True)
        call_and_print(mcp, "page_info", {})
        mcp.close()
        return 0
    if cmd == "call":
        if len(sys.argv) < 3:
            print("usage: mcp_client.py call <tool> '<json>'")
            return 2
        args = {}
        if len(sys.argv) > 3:
            if sys.argv[3].endswith(".json"):
                with open(sys.argv[3], "r", encoding="utf-8") as fh:
                    args = json.load(fh)
            else:
                args = json.loads(sys.argv[3])
        mcp = MCP()
        mcp.send("initialize", {})
        mcp.send("notifications/initialized", {}, notification=True)
        call_and_print(mcp, sys.argv[2], args)
        mcp.close()
        return 0
    if cmd == "demo":
        return demo(sys.argv[2] if len(sys.argv) > 2 else "coffee")
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main())
