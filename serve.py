# `make dev`: python3 -m http.server, but with Cache-Control: no-store, so a reload always runs the files as they are
# (browsers otherwise cache ES modules by heuristic, and a page can run new HTML against an old module).
import http.server, sys

class NoStore(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

http.server.test(HandlerClass=NoStore, port=int(sys.argv[1]), bind='127.0.0.1')
