# SPDX-License-Identifier: GPL-3.0-only
from pathlib import Path
import json
root = Path(__file__).resolve().parents[1]
def data(name):
    return json.loads((root/'data'/(name+'.json')).read_text(encoding='utf-8'))
maps = [{k:m[k] for k in ('id','name','cells')} for m in data('garrison_maps')['maps']]
melee = [name for name, profile in data('operator_profiles')['operators'].items() if profile['position']=='近战']
(root/'src/ui/src/lib/mobileBoard.json').write_text(json.dumps(dict(maps=maps,melee=melee),ensure_ascii=False),encoding='utf-8')
