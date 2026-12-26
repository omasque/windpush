"""Daikin unit details for the wall panel (owner 21 Dec 2026: "track the unit's internal metrics, warnings or issues ... fold those into the
bottom of the aircon panel"). Runs inside the Home Assistant container (it has airtouch5py), read-only: once a minute it connects to the
AirTouch 5 console, reads the unit's ability, status and error text and every zone's status, disconnects, and writes
/config/www/home/daikin.json for the panel. The AirTouch only passes on the Daikin's fault codes: no coil or compressor temperatures.
The console's address is found from Home Assistant's own open connection to port 9005 (it moved from .180 to .145 by 21 Dec)."""
import asyncio, json, time, socket, os
from airtouch5py.airtouch5_simple_client import Airtouch5SimpleClient
from airtouch5py.packets.ac_error_information import AcErrorInformationData, AcErrorInformationRequestData
OUT = '/config/www/home/daikin.json'
def console_ip():
    for l in open('/proc/net/tcp').read().splitlines()[1:]:
        p = l.split(); ip, port = p[2].split(':')
        if int(port, 16) == 9005 and p[3] == '01': return socket.inet_ntoa(bytes.fromhex(ip)[::-1])
    return 'airtouch.local'
def plain(v): return v.name.lower() if hasattr(v, 'name') else v
async def read():
    ip = console_ip(); c = Airtouch5SimpleClient(ip); await c.connect_and_stay_connected()
    try:
        ac = list(c.latest_ac_status.values())[0]; ab = c.ac[0]; names = {z.zone_number: z.zone_name for z in c.zones}
        got = asyncio.get_running_loop().create_future()
        c.data_packet_callbacks.append(lambda p: isinstance(p.data, AcErrorInformationData) and not got.done() and got.set_result(p.data.error_info))
        err = ''
        if ac.error_code:
            try:
                await c.send_packet(c.data_packet_factory.ac_error_information_request(AcErrorInformationRequestData(0)) if hasattr(c.data_packet_factory, 'ac_error_information_request') else None)
                err = await asyncio.wait_for(got, 5)
            except Exception: err = ''
        return {'at': int(time.time()), 'console': ip, 'console_version': c.console_version, 'name': ab.ac_name,
                'power': plain(ac.ac_power_state), 'mode': plain(ac.ac_mode), 'fan': plain(ac.ac_fan_speed), 'set': ac.ac_setpoint,
                'temp': ac.temperature, 'error_code': ac.error_code, 'error': err, 'turbo': ac.turbo_active, 'bypass': ac.bypass_active,
                'spill': ac.spill_active, 'timer': ac.timer_set,
                'zones': [{'name': names.get(z.zone_number), 'power': plain(z.zone_power_state), 'control': plain(z.control_method),
                           'open': round(z.open_percentage * 100), 'set': z.set_point, 'temp': z.temperature, 'sensor': z.has_sensor,
                           'low_battery': z.is_low_battery, 'spill': z.spill_active} for z in c.latest_zone_status.values()]}
    finally: await c.disconnect()
while True:
    try:
        d = asyncio.run(asyncio.wait_for(read(), 30)); tmp = OUT + '.tmp'
        json.dump(d, open(tmp, 'w')); os.replace(tmp, OUT)
    except Exception as e:
        try:
            d = json.load(open(OUT)); d['problem'] = f'{type(e).__name__} at {time.strftime("%H:%M")}'; json.dump(d, open(OUT, 'w'))
        except Exception: pass
    time.sleep(60)
