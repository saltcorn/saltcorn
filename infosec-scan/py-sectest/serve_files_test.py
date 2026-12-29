"""
GHSA-pgrq-m45p-hj66: stored XSS via uploaded files.

Any self-registered user can upload files. When somebody else, e.g. an admin,
opens such a file, it must not run script on the Saltcorn origin, no matter
which route serves it.
"""
import os
import re
import shutil
import tempfile
from urllib.parse import urljoin

import pytest

from scsession import SaltcornSession

ADMIN = ("admin@foo.com", "AhGGr6rhu45")
ATTACKER = ("attacker@mail.com", "ty435y5OPtyj")

ROUTES = [
    "/files/serve/",
    "/files/resize/0/0/",  # width 0: sends the original file
    "/files/resize/100/0/",
    "/api/serve-files/",
]

SCRIPT = "document.title='PWNED'"
HTML = f"<html><body>hello<script>{SCRIPT}</script></body></html>"
XHTML = (
    '<html xmlns="http://www.w3.org/1999/xhtml"><body>hello'
    f"<script><![CDATA[{SCRIPT}]]></script></body></html>"
)
SVG = (
    f'<svg xmlns="http://www.w3.org/2000/svg" onload="{SCRIPT}">'
    f'<script><![CDATA[{SCRIPT}]]></script><circle cx="5" cy="5" r="4"/></svg>'
)
MALICIOUS = {
    "xss.html": ("text/html", HTML),
    "xss.xhtml": ("application/xhtml+xml", XHTML),
    "xss.svg": ("image/svg+xml", SVG),
    "xss.mathml": ("application/mathml+xml", XHTML),
    "xss.xml": ("application/xml", XHTML),
    "xss.xsl": ("application/xml", XHTML),
    "xss.xslt": ("application/xslt+xml", XHTML),
    "xss.rss": ("application/rss+xml", XHTML),
    "xss.atom": ("application/atom+xml", XHTML),
    "xss.rdf": ("application/rdf+xml", XHTML),
    # the mimetype claimed by the uploader must not matter
    "claims_png.html": ("image/png", HTML),
    "claims_png.xml": ("image/png", XHTML),
}
PNG = bytes.fromhex(
    "89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de"
    "0000000c49444154789c63f8cfc0000003010100c9fe92ef0000000049454e44ae426082"
)


def content_type(resp):
    return resp.headers.get("Content-Type", "").split(";")[0].strip().lower()


def sandbox_flags(resp):
    """flags of the CSP sandbox directive, None if there is no sandbox"""
    for directive in resp.headers.get("Content-Security-Policy", "").split(";"):
        words = directive.lower().split()
        if words and words[0] == "sandbox":
            return set(words[1:])
    return None


def can_run_script_as_saltcorn(resp):
    """
    Would a browser that opens this response run its scripts on the Saltcorn
    origin? This checks for the effect and not for one specific protection:
    an inert type and a sandbox are both fine.
    """
    flags = sandbox_flags(resp)
    if flags is not None and not {"allow-scripts", "allow-same-origin"} <= flags:
        return False
    ctype = content_type(resp)
    sniffed = (
        not ctype or resp.headers.get("X-Content-Type-Options", "").lower() != "nosniff"
    )
    return sniffed or ctype in ("text/html", "text/xml", "application/xml") or (
        ctype.endswith("+xml")
    )


class Test:
    def setup_class(self):
        # uploads must not end up in the real file store
        self.old_file_store = os.environ.get("SALTCORN_FILE_STORE")
        self.file_store = tempfile.mkdtemp(prefix="sc_sectest_files_")
        os.environ["SALTCORN_FILE_STORE"] = self.file_store
        self.sess = None
        try:
            SaltcornSession.reset_to_fixtures()
            self.sess = SaltcornSession(3001)
            self.attacker = SaltcornSession(3001, open_process=False)
            self.admin = SaltcornSession(3001, open_process=False)
            self.public = SaltcornSession(3001, open_process=False)

            self.attacker.get("/auth/signup")
            self.submit_credentials(self.attacker, "/auth/signup", ATTACKER)
            self.admin.get("/auth/login")
            self.submit_credentials(self.admin, "/auth/login", ADMIN)

            for name, (mimetype, content) in MALICIOUS.items():
                self.upload(self.attacker, name, content, mimetype)
                self.upload(self.attacker, f"public_{name}", content, mimetype, 100)
            self.upload(self.attacker, "pixel.png", PNG, "image/png")
            self.upload(self.admin, "own.html", HTML, "text/html")
            self.upload(self.admin, "own.xml", XHTML, "application/xml")
        except BaseException:
            # pytest does not call teardown_class when setup_class fails
            self.teardown_class(self)
            raise

    def teardown_class(self):
        if self.sess is not None:
            self.sess.close()
        if self.old_file_store is None:
            os.environ.pop("SALTCORN_FILE_STORE", None)
        else:
            os.environ["SALTCORN_FILE_STORE"] = self.old_file_store
        shutil.rmtree(self.file_store, ignore_errors=True)

    # helpers
    @staticmethod
    def submit_credentials(sess, url, credentials):
        email, password = credentials
        sess.postForm(
            url, {"email": email, "password": password, "_csrf": sess.csrf()}
        )
        assert sess.redirect_url == "/"
        sess.follow_redirect()

    @staticmethod
    def upload(sess, name, content, mimetype, min_role_read=None):
        sess.get("/auth/settings")
        assert sess.status == 200
        data = {"_csrf": sess.csrf()}
        if min_role_read is not None:
            data["min_role_read"] = str(min_role_read)
        resp = sess.session.post(
            urljoin(sess.base_url, "/files/upload"),
            data=data,
            files={"file": (name, content, mimetype)},
            headers={
                "X-Requested-With": "XMLHttpRequest",
                "CSRF-Token": sess.csrf(),
            },
        )
        assert resp.status_code == 200
        assert resp.json()["success"]["filename"] == name

    @staticmethod
    def fetch(sess, path, headers=None):
        # the raw response, SaltcornSession.get does not keep the headers
        return sess.session.get(
            urljoin(sess.base_url, path),
            headers=headers,
            allow_redirects=False,
            timeout=30,
        )

    # preconditions, without them the tests below would prove nothing
    def test_roles(self):
        assert self.fetch(self.admin, "/useradmin").status_code == 200
        assert self.fetch(self.attacker, "/useradmin").status_code == 302

    # the attack
    @pytest.mark.parametrize("name", MALICIOUS)
    @pytest.mark.parametrize("route", ROUTES)
    def test_admin_opens_attacker_file(self, route, name):
        resp = self.fetch(self.admin, route + name)
        assert resp.status_code == 200
        assert "hello" in resp.text or "<circle" in resp.text
        assert not can_run_script_as_saltcorn(resp), dict(resp.headers)

    @pytest.mark.parametrize("name", MALICIOUS)
    @pytest.mark.parametrize("route", ROUTES)
    def test_public_attacker_file(self, route, name):
        resp = self.fetch(self.public, f"{route}public_{name}")
        assert resp.status_code == 200
        assert not can_run_script_as_saltcorn(resp), dict(resp.headers)

    # A browser may have cached the file from a version without protections. A 304
    # updates the stored policy but not the type, so it has to contain the sandbox
    @pytest.mark.parametrize("name", ["xss.html", "xss.xhtml", "xss.xml", "xss.rss"])
    @pytest.mark.parametrize("route", ROUTES)
    def test_cached_attacker_file(self, route, name):
        etag = self.fetch(self.admin, route + name).headers["ETag"]
        resp = self.fetch(self.admin, route + name, {"If-None-Match": etag})
        assert resp.status_code == 304
        assert sandbox_flags(resp) == set()

    @pytest.mark.parametrize("route", ROUTES)
    def test_svg_is_sanitized(self, route):
        resp = self.fetch(self.admin, route + "xss.svg")
        assert content_type(resp) == "image/svg+xml"
        assert "<circle" in resp.text
        assert not re.search(r"<script|onload|PWNED", resp.text, re.I)

    # own files: html is rendered, but must not get the session of the user
    @pytest.mark.parametrize("route", ROUTES)
    def test_own_html_is_isolated(self, route):
        resp = self.fetch(self.admin, route + "own.html")
        assert resp.status_code == 200
        assert content_type(resp) == "text/html"
        assert "allow-same-origin" not in sandbox_flags(resp)
        assert not can_run_script_as_saltcorn(resp)

    @pytest.mark.parametrize("route", ROUTES)
    def test_own_xml_is_isolated(self, route):
        resp = self.fetch(self.admin, route + "own.xml")
        assert resp.status_code == 200
        assert not can_run_script_as_saltcorn(resp), dict(resp.headers)

    # the fix must not break normal files or access control
    @pytest.mark.parametrize("route", [r for r in ROUTES if "/100/" not in r])
    def test_image_is_unchanged(self, route):
        resp = self.fetch(self.admin, route + "pixel.png")
        assert resp.status_code == 200
        assert content_type(resp) == "image/png"
        assert sandbox_flags(resp) is None
        assert resp.content == PNG

    @pytest.mark.parametrize("name", ["xss.html", "xss.svg", "xss.xml", "pixel.png"])
    @pytest.mark.parametrize("route", ROUTES)
    def test_private_file_is_not_public(self, route, name):
        assert self.fetch(self.public, route + name).status_code == 404

    @pytest.mark.parametrize("route", ROUTES)
    def test_xml_can_be_used_as_data(self, route):
        resp = self.fetch(self.admin, route + "xss.xml")
        assert content_type(resp) == "application/xml"
        assert resp.text == XHTML

    @pytest.mark.parametrize("route", ROUTES)
    def test_unreadable_svg_is_answered(self, route):
        # a folder can't be read as a file. fetch fails if there is no answer
        os.makedirs(
            os.path.join(self.file_store, "public", "folder.svg"), exist_ok=True
        )
        assert self.fetch(self.admin, route + "folder.svg").status_code >= 400
