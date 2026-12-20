"""Web API tests (0.3.0): half-finished saves, name conflicts, rename, located issues,
body limits, connection close, and pack-import backup folders. Runs on any OS."""
import http.client
import json
import os
from pathlib import Path
import shutil
import socket
import sys
import tempfile
import threading
import time
import unittest
from http.server import ThreadingHTTPServer

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import se_pack  # noqa: E402
import se_web  # noqa: E402


class WebBase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix='se-web-')
        se_web.DATA_DIR = cls.tmp
        cls.httpd = ThreadingHTTPServer(('127.0.0.1', 0), se_web.Handler)
        cls.httpd.daemon_threads = True
        cls.httpd.hub_managed = False
        cls.port = cls.httpd.server_address[1]
        se_web.Handler.port = cls.port
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def setUp(self):
        shutil.rmtree(os.path.join(self.tmp, 'projects'), ignore_errors=True)

    def call(self, method, path, body=None, raw=None, headers=None):
        conn = http.client.HTTPConnection('127.0.0.1', self.port, timeout=10)
        h = {'X-Toolbox-Request': '1', 'Content-Type': 'application/json'}
        h.update(headers or {})
        data = raw if raw is not None else (json.dumps(body).encode('utf-8') if body is not None else None)
        try:
            conn.request(method, path, body=data, headers=h)
            resp = conn.getresponse()
            text = resp.read().decode('utf-8')
            return resp.status, json.loads(text) if text else None, resp
        finally:
            conn.close()

    def save(self, project, **extra):
        return self.call('POST', '/api/project/save', dict(extra, project=project))

    def files(self):
        d = os.path.join(self.tmp, 'projects')
        return sorted(os.listdir(d)) if os.path.isdir(d) else []


def proj(name, tasks=None, **kw):
    p = {'name': name, 'title': '', 'tasks': tasks if tasks is not None else []}
    p.update(kw)
    return p


class SaveTests(WebBase):
    def test_half_finished_project_saves(self):
        st, js, _ = self.save(proj('Draft', [{'name': 'Empty', 'steps': []}]))
        self.assertEqual(st, 200, js)
        self.assertTrue(js['ok'])
        self.assertGreaterEqual(js['result']['issues'], 1)
        self.assertEqual(self.files(), ['Draft.json'])

    def test_save_needs_a_name(self):
        st, js, _ = self.save(proj(''))
        self.assertEqual(st, 400)
        self.assertEqual(js['error']['code'], 'INVALID_PROJECT')
        self.assertEqual(self.files(), [])

    def test_reserved_and_unsafe_names_rejected(self):
        for bad in ('CON', 'a|b', '!!!'):
            st, js, _ = self.save(proj(bad))
            self.assertEqual(st, 400, bad)
        self.assertEqual(self.files(), [])

    def test_bad_structure_rejected(self):
        st, js, _ = self.save({'name': 'X', 'tasks': {'not': 'a list'}})
        self.assertEqual(st, 400)

    def test_same_file_name_conflict_returns_409(self):
        self.assertEqual(self.save(proj('My Tool', [{'name': 'A', 'steps': []}]))[0], 200)
        st, js, _ = self.save(proj('My-Tool'))
        self.assertEqual(st, 409)
        self.assertEqual(js['error']['code'], 'NAME_TAKEN')
        self.assertEqual(js['error']['detail']['name'], 'My Tool')
        self.assertEqual(js['error']['detail']['file'], 'My-Tool.json')
        self.assertEqual(js['error']['detail']['tasks'], 1)
        with open(os.path.join(self.tmp, 'projects', 'My-Tool.json'), encoding='utf-8') as f:
            self.assertEqual(json.load(f)['name'], 'My Tool')      # untouched

    def test_own_project_case_change_no_conflict(self):
        self.save(proj('Tool'))
        st, _, _ = self.save(proj('TOOL'), originalName='Tool')
        self.assertEqual(st, 200)
        self.assertEqual(len(self.files()), 1)          # one file on every OS

    def test_save_as_keeps_original(self):
        self.save(proj('Orig'))
        st, _, _ = self.save(proj('Copy'), originalName='Orig')
        self.assertEqual(st, 200)
        self.assertEqual(self.files(), ['Copy.json', 'Orig.json'])

    def test_overwrite_after_confirm(self):
        self.save(proj('My Tool'))
        st, js, _ = self.save(proj('My-Tool', [{'name': 'B', 'steps': []}]), overwrite=True)
        self.assertEqual(st, 200, js)
        with open(os.path.join(self.tmp, 'projects', 'My-Tool.json'), encoding='utf-8') as f:
            self.assertEqual(json.load(f)['name'], 'My-Tool')

    def test_resave_own_project_no_conflict(self):
        self.save(proj('Mine'))
        st, _, _ = self.save(proj('Mine', [{'name': 'T', 'steps': []}]), originalName='Mine')
        self.assertEqual(st, 200)

    def test_rename_removes_old_file(self):
        self.save(proj('Old Name'))
        st, js, _ = self.save(proj('New Name'), originalName='Old Name', renameFrom='Old Name')
        self.assertEqual(st, 200, js)
        self.assertEqual(self.files(), ['New-Name.json'])

    def test_rename_onto_existing_needs_confirm(self):
        self.save(proj('A1'))
        self.save(proj('B1'))
        st, js, _ = self.save(proj('B1'), originalName='A1', renameFrom='A1')
        self.assertEqual(st, 409)
        self.assertEqual(self.files(), ['A1.json', 'B1.json'])


class ValidateTests(WebBase):
    def test_issues_have_locations(self):
        p = proj('', [
            {'name': 'One', 'steps': []},
            {'name': 'Two', 'key': '1', 'steps': [{'block': 'no.such.block'}]},
        ])
        st, js, _ = self.call('POST', '/api/validate', {'project': p})
        self.assertEqual(st, 200)
        issues = js['result']['issues']
        self.assertEqual(len(issues), len(js['result']['errors']))
        self.assertTrue(any(i['field'] == 'name' and i['task'] is None for i in issues))
        self.assertTrue(any(i['task'] == 0 and i['step'] is None for i in issues))
        self.assertTrue(any(i['task'] == 1 and i['step'] == 0 for i in issues))
        self.assertTrue(any(i['task'] == 1 and i['step'] is None for i in issues))   # key error

    def test_empty_title_is_fine(self):
        p = proj('T', [{'name': 'A', 'steps': [{'block': 'gen.echo'}]}])
        st, js, _ = self.call('POST', '/api/validate', {'project': p})
        self.assertFalse(any('標題' in e for e in js['result']['errors']), js)

    def test_export_still_requires_valid_project(self):
        st, js, _ = self.call('POST', '/api/export', {'project': proj('Bad', [{'name': 'A', 'steps': []}])})
        self.assertEqual(st, 400)
        self.assertEqual(js['error']['code'], 'INVALID_PROJECT')


class TransportTests(WebBase):
    def test_too_large_body_413(self):
        st, js, resp = self.call('POST', '/api/validate', raw=b'{' + b' ' * (se_web.MAX_BODY + 10) + b'}')
        self.assertEqual(st, 413)
        self.assertEqual(js['error']['code'], 'TOO_LARGE')
        self.assertEqual(resp.getheader('Connection'), 'close')

    def test_pack_paths_allow_bigger_body(self):
        # 2 MB of whitespace around an invalid pack: over MAX_BODY but under PACK_MAX_BODY,
        # so it reaches the parser (PACK_INVALID) instead of 413.
        content = '{"format": "nope"}' + ' ' * (2 * 1024 * 1024)
        st, js, _ = self.call('POST', '/api/pack/preview', {'content': content})
        self.assertEqual(st, 400, js)
        self.assertEqual(js['error']['code'], 'PACK_INVALID')

    def test_error_closes_connection_and_client_sees_clean_close(self):
        s = socket.create_connection(('127.0.0.1', self.port), timeout=5)
        try:
            s.sendall(b'POST /api/validate HTTP/1.1\r\nHost: 127.0.0.1:%d\r\n'
                      b'Content-Length: 2\r\n\r\n{}' % self.port)        # no toolbox header
            buf = b''
            t0 = time.monotonic()
            while True:
                chunk = s.recv(65536)
                if not chunk:
                    break
                buf += chunk
            head = buf.split(b'\r\n\r\n', 1)[0].decode('latin-1')
            self.assertIn(' 403 ', head.splitlines()[0])
            self.assertIn('Connection: close', head)
            self.assertLess(time.monotonic() - t0, 3)
        finally:
            s.close()

    def test_many_sequential_requests(self):
        for _ in range(50):
            st, js, _ = self.call('GET', '/api/health')
            self.assertEqual(st, 200)
            self.assertEqual(js['version'], se_web.VERSION)


class BackupTests(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp(prefix='se-bk-')

    def tearDown(self):
        shutil.rmtree(self.d, ignore_errors=True)

    def test_same_second_gets_unique_folders(self):
        a = se_pack._new_backup_dir(self.d)
        b = se_pack._new_backup_dir(self.d)
        self.assertNotEqual(a, b)
        self.assertTrue(os.path.isdir(a) and os.path.isdir(b))

    def test_prune_keeps_latest_ten(self):
        root = os.path.join(self.d, 'backups')
        os.makedirs(root)
        names = ['pack-import-202601%02d-120000' % i for i in range(1, 13)]
        names += ['pack-import-20260112-120000-2', 'other-folder']
        for n in names:
            os.makedirs(os.path.join(root, n))
        removed = se_pack.prune_backups(self.d)
        left = sorted(os.listdir(root))
        self.assertIn('other-folder', left)
        self.assertEqual(len([n for n in left if n.startswith('pack-import-')]), 10)
        self.assertIn('pack-import-20260112-120000-2', left)
        self.assertEqual(sorted(removed), ['pack-import-20260101-120000', 'pack-import-20260102-120000',
                                           'pack-import-20260103-120000'])


if __name__ == '__main__':
    unittest.main()
