# -*- coding: utf-8 -*-
"""Verify that a tampered receipt fails verification."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "client"))
from mcp_client import MCP


def main():
    m = MCP()
    m.send("initialize", {})
    m.send("notifications/initialized", {}, notification=True)
    result = m.call("page_info", {})
    payload = json.loads(result["content"][0]["text"])
    receipt = payload["receipt"]
    print("original tool:", receipt["tool"])
    print("valid as issued:", m.call("verify_receipt", {"receipt": receipt})["content"][0]["text"])
    receipt["tool"] = "submit_evil"
    print("after tamper:", m.call("verify_receipt", {"receipt": receipt})["content"][0]["text"])
    m.close()


if __name__ == "__main__":
    main()
