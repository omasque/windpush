"""The "if this, then that" rules shown on the panel. Run to create or update them in Home Assistant. Switch them on and off on the panel.
Nothing that makes noise, changes the aircon or lights up the street starts switched on."""
import sys; from ha import *
SEE='binary_sensor.front_camera_'; TANK='water_heater.hot_water_tank'; FEED='sensor.home_solar_feed'
night={'condition':'time','after':'23:00:00','before':'05:00:00'}
def siren(sec): return [{'action':'siren.turn_on','target':{'entity_id':'siren.front_camera_siren'},'data':{'duration':sec}}]
selling=lambda w:"{{ state_attr('%s','live') and (state_attr('%s','grid') | int(0)) < -%d }}"%(FEED,FEED,w)
R=[
 ('cam_save_picture','Save a picture when someone or a car is seen',True,
   [{'trigger':'state','entity_id':[SEE+'person',SEE+'vehicle',SEE+'pet'],'from':'off','to':'on'}],[],
   [{'action':'camera.snapshot','target':{'entity_id':'camera.front_camera_fluent'},'data':{'filename':"/config/media/front_camera/{{ now().strftime('%Y-%m/%Y%m%d-%H%M%S') }}-{{ trigger.entity_id.split('_')[-1] }}.jpg"}},{'delay':20}]),
 ('cam_siren_night','Siren for 5 seconds if a person is seen between 11 pm and 5 am',False,[{'trigger':'state','entity_id':SEE+'person','from':'off','to':'on'}],[night],siren(5)+[{'delay':60}]),
 ('cam_siren_any','Siren for 5 seconds whenever a person is seen',False,[{'trigger':'state','entity_id':SEE+'person','from':'off','to':'on'}],[],siren(5)+[{'delay':60}]),
 ('cam_light_person','Floodlight for 2 minutes when a person is seen after dark',False,[{'trigger':'state','entity_id':SEE+'person','from':'off','to':'on'}],[{'condition':'state','entity_id':'sun.sun','state':'below_horizon'}],
   [{'action':'light.turn_on','target':{'entity_id':'light.front_camera_floodlight'}},{'delay':120},{'action':'light.turn_off','target':{'entity_id':'light.front_camera_floodlight'}}]),
 ('hw_spare_solar','Top up hot water with spare solar (selling over 2 kW)',False,[{'trigger':'time_pattern','minutes':'/5'}],
   [{'condition':'template','value_template':selling(2000)},{'condition':'template','value_template':"{{ states('%s') in ['heat_pump','eco'] and (state_attr('%s','current_temperature')|float(99)) < (state_attr('%s','temperature')|float(0)) }}"%(TANK,TANK,TANK)}],
   [{'action':'water_heater.set_operation_mode','target':{'entity_id':TANK},'data':{'operation_mode':'performance'}}]),
 ('ac_spare_solar','Cool to 24° with spare solar when it is over 27° inside',False,[{'trigger':'time_pattern','minutes':'/5'}],
   [{'condition':'state','entity_id':'climate.ac_0','state':'off'},{'condition':'template','value_template':selling(3000)},{'condition':'template','value_template':"{{ (state_attr('climate.ac_0','current_temperature')|float(0)) > 27 }}"}],
   [{'action':'climate.set_hvac_mode','target':{'entity_id':'climate.ac_0'},'data':{'hvac_mode':'cool'}},{'action':'climate.set_temperature','target':{'entity_id':'climate.ac_0'},'data':{'temperature':24}},{'delay':'01:00:00'}]),
 ('ac_off_midnight','Turn the aircon off at midnight',False,[{'trigger':'time','at':'00:00:00'}],[],[{'action':'climate.set_hvac_mode','target':{'entity_id':'climate.ac_0'},'data':{'hvac_mode':'off'}}]),
 ('ac_off_outage','Turn the aircon off if the power goes out, to save the battery',False,[{'trigger':'template','value_template':"{{ state_attr('%s','live') and state_attr('%s','grid_on') == false }}"%(FEED,FEED),'for':'00:01:00'}],[],[{'action':'climate.set_hvac_mode','target':{'entity_id':'climate.ac_0'},'data':{'hvac_mode':'off'}}]),
]
if __name__=='__main__':
    t=admin(); have={s['attributes'].get('id') for s in req('/api/states',tok=t) if s['entity_id'].startswith('automation.')}
    import time
    NEVER=[{'condition':'template','value_template':'{{ false }}'}]
    for i,n,on,tr,co,ac in R:
        put=lambda c: req('/api/config/automation/config/panel_'+i,{'alias':n,'description':'Home panel rule','mode':'single','max_exceeded':'silent','triggers':tr,'conditions':c,'actions':ac},t)
        find=lambda: [s for s in req('/api/states',tok=t) if s['attributes'].get('id')=='panel_'+i]
        if 'panel_'+i not in have and not on:      # first time: create it unable to act, switch it off, then give it its real conditions
            put(NEVER)
            while not find(): time.sleep(.5)
            req('/api/services/automation/turn_off',{'entity_id':find()[0]['entity_id'],'stop_actions':True},t); time.sleep(1)
        put(co); time.sleep(1.5); e=find()[0]; print(e['state'],e['entity_id'])
