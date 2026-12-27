"""Serve a trusted local replay archive on loopback only. No installation required."""
import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from zipfile import ZipFile


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive', type=Path)
    args = parser.parse_args()
    with ZipFile(args.archive) as z:
        class Player(BaseHTTPRequestHandler):
            def do_GET(self):
                url = self.path.split('?')[0]
                name = 'player.html' if url == '/' else url.lstrip('/')
                if name not in z.namelist() or not name.endswith(('.js', '.html', '.json')):
                    self.send_error(404)
                    return
                data = z.read(name)
                self.send_response(200)
                media = {'js':'text/javascript', 'html':'text/html', 'json':'application/json'}
                self.send_header('Content-Type', media[name.split('.')[-1]] + '; charset=utf-8')
                self.send_header('Content-Length', str(len(data)))
                self.send_header('Cache-Control', 'no-store')
                self.end_headers()
                self.wfile.write(data)
        with ThreadingHTTPServer(('127.0.0.1', 0), Player) as server:
            print(f'Open http://127.0.0.1:{server.server_port}/   Ctrl+C to close', flush=True)
            try:
                server.serve_forever()
            except KeyboardInterrupt:
                pass


if __name__ == '__main__':
    main()
