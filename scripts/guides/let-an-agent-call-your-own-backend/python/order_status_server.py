"""Serve get_order_status over HTTP so an AcruxCore agent can call it.

The function below is the one an app used to pass in `client_tools`. This file puts it
behind `GET /orders/<order_id>`, checks a bearer token, and returns the same dict as JSON.
It uses only the Python standard library.

Run it:
    ORDER_API_TOKEN=change-me python order_status_server.py
    curl -H "Authorization: Bearer change-me" http://localhost:8787/orders/TG-1042

AcruxCore calls tools from its own servers and refuses private and loopback addresses,
so put this behind a public HTTPS URL (your deployed backend, or a tunnel such as
`ngrok http 8787` while you try it).
"""

import hmac
import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

TOKEN = os.environ["ORDER_API_TOKEN"]
PORT = int(os.environ.get("PORT", "8787"))

# Demo data. In your app this is a database query.
ORDERS = {
    "TG-1042": {"status": "shipped", "carrier": "UPS", "tracking": "1Z999AA10123456784", "expected_delivery": "2026-12-09"},
    "TG-1043": {"status": "processing", "carrier": None, "tracking": None, "expected_delivery": "2026-12-12"},
    "TG-1044": {"status": "delivered", "carrier": "USPS", "tracking": "9400111899223197428490", "expected_delivery": "2026-12-03"},
}


def get_order_status(order_id: str) -> dict:
    """The tool's logic, unchanged from the client-side version."""
    order = ORDERS.get(order_id.strip().upper())
    if order is None:
        return {"order_id": order_id, "found": False}
    return {"order_id": order_id, "found": True, **order}


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        auth = self.headers.get("Authorization", "")
        if not hmac.compare_digest(auth, f"Bearer {TOKEN}"):
            return self.reply(401, {"error": "unauthorized"})
        parts = self.path.split("?")[0].strip("/").split("/")
        if len(parts) != 2 or parts[0] != "orders":
            return self.reply(404, {"error": "not found"})
        self.reply(200, get_order_status(parts[1]))

    def reply(self, status: int, body: dict):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


if __name__ == "__main__":
    print(f"Order status API on http://localhost:{PORT}/orders/<order_id>", flush=True)
    ThreadingHTTPServer(("", PORT), Handler).serve_forever()
