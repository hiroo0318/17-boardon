"""로컬 미리보기 서버 — dev/web 을 캐시 없이 보여 준다(고친 파일이 바로 보이도록).
사용: python3 dev/tools/serve.py 8790 dev/web
"""
import functools
import http.server
import sys


class NoCache(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()


port = int(sys.argv[1]) if len(sys.argv) > 1 else 8790
directory = sys.argv[2] if len(sys.argv) > 2 else 'dev/web'
handler = functools.partial(NoCache, directory=directory)
http.server.ThreadingHTTPServer(('127.0.0.1', port), handler).serve_forever()
