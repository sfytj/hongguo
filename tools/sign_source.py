#!/usr/bin/env python3
"""CI 用：把 src/ 下的红果模块打包、签名，输出到 v1/modules/hongguo/。

环境变量：
    SOURCE_SIGNING_KEY        base64 的 Ed25519 私钥种子（32 字节），放在仓库 Secret 里
    SOURCE_SIGNING_KEY_FILE   也可以给一个 JSON 文件路径（本地调试用）

版本号取自 src/manifest.json；改代码时记得同时把版本号调大。
"""

from __future__ import annotations

import base64
import hashlib
import io
import json
import os
import sys
import zipfile
from pathlib import Path

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

ROOT = Path(__file__).resolve().parents[1]
MODULE_ID = 'hongguo'
API_VERSION = 1


def load_seed() -> bytes:
    raw = os.environ.get('SOURCE_SIGNING_KEY', '').strip()
    if raw:
        return base64.b64decode(raw)
    path = os.environ.get('SOURCE_SIGNING_KEY_FILE', '').strip()
    if path:
        data = json.loads(Path(path).read_text(encoding='utf-8'))
        return base64.b64decode(data['privateKey'])
    raise SystemExit('缺少 SOURCE_SIGNING_KEY')


def parts(value: str) -> tuple[int, ...]:
    numbers = [int(part) for part in str(value).split('.')[:3] if part.isdigit()]
    while len(numbers) < 3:
        numbers.append(0)
    return tuple(numbers)


def latest_version() -> str:
    path = ROOT / 'v1' / 'modules' / MODULE_ID / 'latest.json'
    if not path.exists():
        return '0.0.0'
    try:
        return str(json.loads(path.read_text(encoding='utf-8'))['apis'][str(API_VERSION)]['version'])
    except (KeyError, ValueError, TypeError):
        return '0.0.0'


def next_version(source_version: str) -> str:
    # 你手动把 manifest 版本调大就用你的；否则在当前已发布版本上自动 +1。
    latest = latest_version()
    if parts(source_version) > parts(latest):
        return source_version
    major, minor, patch = parts(latest)
    return f'{major}.{minor}.{patch + 1}'


def main() -> int:
    source = ROOT / 'src'
    manifest = json.loads((source / 'manifest.json').read_text(encoding='utf-8'))
    if manifest.get('id') != MODULE_ID:
        raise SystemExit(f'模块 id 必须是 {MODULE_ID}')
    if manifest.get('api') != API_VERSION:
        raise SystemExit(f'模块 api 必须是 {API_VERSION}')
    version = next_version(str(manifest.get('version', '0.0.0')).strip())
    if not all(part.isdigit() for part in version.split('.')):
        raise SystemExit(f'版本号无效：{version}')
    manifest['version'] = version

    code = (source / 'main.js').read_bytes()
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for name, data in (
            ('manifest.json', json.dumps(manifest, ensure_ascii=False, indent=2).encode('utf-8')),
            ('main.js', code),
        ):
            info = zipfile.ZipInfo(name, date_time=(2026, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o600 << 16
            archive.writestr(info, data)
    package = buffer.getvalue()

    key = Ed25519PrivateKey.from_private_bytes(load_seed())
    release = {
        'version': version,
        'sha256': hashlib.sha256(package).hexdigest(),
        'sig': base64.b64encode(key.sign(package)).decode('ascii'),
        'path': f'{MODULE_ID}-{version}.zip',
    }

    target = ROOT / 'v1' / 'modules' / MODULE_ID
    target.mkdir(parents=True, exist_ok=True)
    (target / release['path']).write_bytes(package)
    (target / 'latest.json').write_text(
        json.dumps({'format': 1, 'apis': {str(API_VERSION): release}}, ensure_ascii=False, indent=2) + '\n',
        encoding='utf-8',
    )
    print(f'published {MODULE_ID} {version} sha256={release["sha256"]}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
