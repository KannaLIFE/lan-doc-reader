# -*- coding: utf-8 -*-
# 本地翻译服务：常驻加载 Argos en->zh 模型，提供 POST /translate
import json
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import argostranslate.settings as settings
settings.data_dir = Path('D:/argos')
settings.package_data_dir = Path('D:/argos/packages')
settings.package_dirs = [Path('D:/argos/packages')]
import argostranslate.translate as translate


class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        try:
            length = int(self.headers.get('Content-Length', 0))
            data = json.loads(self.rfile.read(length) or b'{}')
            text = data.get('text', '')
            to = data.get('to', 'zh')
            result = translate.translate(text, 'en', to)
            resp = json.dumps({'translated': result}, ensure_ascii=False).encode('utf-8')
        except Exception as e:
            resp = json.dumps({'translated': '', 'error': str(e)}, ensure_ascii=False).encode('utf-8')
        self.send_response(200)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(resp)))
        self.end_headers()
        self.wfile.write(resp)

    def log_message(self, *a):
        pass


if __name__ == '__main__':
    print('argos translate server on 127.0.0.1:8990', flush=True)
    HTTPServer(('127.0.0.1', 8990), Handler).serve_forever()
