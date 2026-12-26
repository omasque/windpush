"""A few lines to talk to Home Assistant. Set HA_URL, and HA_TOKEN to a long-lived access token (your profile page in Home Assistant, Security)."""
import json, os, urllib.error, urllib.parse, urllib.request
B = os.environ.get('HA_URL', 'http://homeassistant.local:8123').rstrip('/')

def req(path, data=None, tok=None, form=False, method=None):
    h = {}; b = None
    if tok: h['Authorization'] = 'Bearer ' + tok
    if data is not None:
        b = urllib.parse.urlencode(data).encode() if form else json.dumps(data).encode()
        h['Content-Type'] = 'application/x-www-form-urlencoded' if form else 'application/json'
    try: s = urllib.request.urlopen(urllib.request.Request(B + path, b, h, method=method), timeout=120).read()
    except urllib.error.HTTPError as e: s = e.read(); print('HTTP', e.code, path, s[:300])
    try: return json.loads(s)
    except ValueError: return s

def admin():
    t = os.environ.get('HA_TOKEN')
    if not t: raise SystemExit('Set HA_TOKEN first')
    return t
