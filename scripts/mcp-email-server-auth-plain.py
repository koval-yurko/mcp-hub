"""Start mcp-email-server with IMAP AUTHENTICATE PLAIN instead of LOGIN.

Why: ukr.net started to drop the IMAP LOGIN command for the account after
many logins (mcp-email-server opens a new connection and logs in on every
tool call). AUTHENTICATE PLAIN, sent in 1 line, still works.
mcp-email-server 1.20.4 can only use LOGIN, so this launcher replaces
aioimaplib's login() before the server starts.

The patch is checked only against the versions below. On any other version
the launcher refuses to start; re-check the patch, then update the versions.
"""

import base64
import sys
from importlib.metadata import version

EXPECTED = {"mcp-email-server": "1.20.4", "aioimaplib": "2.0.3"}
found = {name: version(name) for name in EXPECTED}
if found != EXPECTED:
    sys.exit(f"mcp-email-server-auth-plain: expected {EXPECTED}, found {found}; re-check the login patch")

from aioimaplib.aioimaplib import AUTH, Command, IMAP4ClientProtocol, change_state  # noqa: E402


@change_state
async def login(self, user, password):
    sasl = base64.b64encode(f"\0{user}\0{password}".encode()).decode()
    response = await self.execute(
        Command("AUTHENTICATE", self.new_tag(), "PLAIN", sasl, loop=self.loop),
        scrub=sasl,
    )
    if response.result == "OK":
        self.state = AUTH
    return response


IMAP4ClientProtocol.login = login

from mcp_email_server.cli import app  # noqa: E402

sys.argv[0] = "mcp-email-server"
sys.exit(app())
