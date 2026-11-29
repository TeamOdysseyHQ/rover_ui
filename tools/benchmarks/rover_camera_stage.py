"""Inspect or stage an isolated camera-only test server; never restart rover services.

Password is entered without echo. New files are staged outside the deployed
repository. --stop terminates only the PID created by this helper.
"""
import argparse
import getpass
import json
import shlex
import sys
from pathlib import Path

from rover_camera_inventory import PinnedKey, command
import paramiko

ROOT = '/home/administratror/Projects/RoverAPI_Endpoint'
STAGE = '/home/administratror/rover-camera-benchmark'

SERVER = r'''
import sys, threading
sys.path.insert(0, '/home/administratror/Projects/RoverAPI_Endpoint')
from fastapi import FastAPI, Form, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from app.api.navigation import camera, camera_ws, camera_webrtc
from gstreamer_capture import GStreamerCapture, select_mode, runtime_status

manager = camera.camera_manager
original_start = manager.start_camera
original_status = manager.get_camera_status
lock = getattr(manager, '_lifecycle_lock', threading.RLock())
capture_locks={}
original_stop=manager.stop_camera
def capture(name):
    with capture_locks.setdefault(name,threading.RLock()):
        cap=manager.cameras.get(name)
        if cap is None or not cap.isOpened():return None
        ok,frame=cap.read()
        return frame if ok else None
def stop(name):
    with lock:
        with capture_locks.setdefault(name,threading.RLock()):return original_stop(name)
manager.capture_frame=capture
manager.stop_camera=stop
def start(name, width=640, height=480, fps=30, pixel_format=None, capture_backend='v4l2'):
    if capture_backend == 'v4l2':
        return original_start(name, width, height, fps, pixel_format)
    if capture_backend != 'gstreamer':
        raise ValueError('Unknown capture backend')
    with lock:
        if name in manager.cameras:
            raise ValueError('Stop camera before changing capture backend')
        formats = manager.get_supported_resolutions(name).get('formats', [])
        fourcc, rate = select_mode(formats, width, height, fps, pixel_format)
        cap = GStreamerCapture(manager._device_path(name), width, height, rate, fourcc)
        manager.cameras[name] = cap
        manager.camera_info[name] = {'width':width,'height':height,'fps':rate,'capture_backend':'gstreamer','pixel_format':fourcc,'device_path':manager._device_path(name)}
        manager.streaming_status[name] = False
        return True
manager.start_camera = start
def status(name):
    with capture_locks.setdefault(name,threading.RLock()):result=original_status(name)
    info=manager.camera_info.get(name,{})
    result['capture_backend']=info.get('capture_backend','v4l2')
    if result['capture_backend']=='gstreamer':result['capture_diagnostics']=manager.cameras[name].diagnostics()
    return result
manager.get_camera_status=status
camera.router.routes[:] = [route for route in camera.router.routes if not (route.path=='/cameras/{camera_name}/start' and 'POST' in route.methods)]
@camera.router.post('/cameras/{camera_name}/start')
def camera_start(camera_name:str,width:int=Form(640),height:int=Form(480),fps:int=Form(30),pixel_format:str=Form('MJPG'),capture_backend:str=Form('v4l2')):
    if manager._device_path(camera_name) is None:raise HTTPException(404,'Unknown camera')
    try:
        if not start(camera_name,width,height,fps,pixel_format,capture_backend):raise HTTPException(503,'Camera unavailable')
    except (ValueError,RuntimeError) as error:raise HTTPException(400,str(error))
    return {'status':'ok','camera':status(camera_name)}
app=FastAPI()
app.add_middleware(CORSMiddleware,allow_origins=['http://127.0.0.1:5173','http://localhost:5173','http://192.168.1.54:5173'],allow_methods=['*'],allow_headers=['*'])
app.include_router(camera.router,prefix='/api/nav')
app.include_router(camera_ws.router,prefix='/api/nav')
app.include_router(camera_webrtc.router,prefix='/api/nav')
@app.get('/api/nav/cameras/capture-backends')
def backends():return {'v4l2':{'available':True},'gstreamer':runtime_status()}
if __name__=='__main__':
    import uvicorn
    uvicorn.run(app,host='192.168.1.3',port=6768,log_level='warning')
'''

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--action',choices=['inspect','stage','allow','stop'],required=True)
    parser.add_argument('--fingerprint',required=True)
    parser.add_argument('--output',type=Path,required=True)
    parser.add_argument('--module',type=Path)
    args=parser.parse_args()
    client=paramiko.SSHClient();client.set_missing_host_key_policy(PinnedKey(args.fingerprint))
    password=getpass.getpass('Rover SSH password: ')
    results={}
    try:
        client.connect('192.168.1.3',username='administratror',password=password,timeout=8,auth_timeout=8,allow_agent=False,look_for_keys=False)
        if args.action=='inspect':
            stdin,stdout,stderr=client.exec_command("sudo -S -p '' ufw status verbose",timeout=10)
            stdin.write(password+'\n');stdin.flush();stdin.channel.shutdown_write()
            results['firewall']={'stdout':stdout.read().decode(errors='replace'),'stderr':stderr.read().decode(errors='replace'),'exit_code':stdout.channel.recv_exit_status()}
        if args.action in {'allow','stop'}:
            rule="allow proto tcp from 192.168.1.54 to 192.168.1.3 port 6768"
            operation=rule+" comment 'rover-camera-benchmark-temporary'" if args.action=='allow' else '--force delete '+rule
            stdin,stdout,stderr=client.exec_command("sudo -S -p '' ufw "+operation,timeout=15)
            stdin.write(password+'\n');stdin.flush();stdin.channel.shutdown_write()
            results['temporary_firewall']={'stdout':stdout.read().decode(errors='replace'),'stderr':stderr.read().decode(errors='replace'),'exit_code':stdout.channel.recv_exit_status()}
        password=None
        if args.action=='inspect':
            for label,cmd in {
                'runtime':f'{ROOT}/.venv/bin/python -V; python3 -V; ls -l {ROOT}/.venv/bin/python; tail -25 {ROOT}/main.py',
                'camera':f'sed -n "215,365p" {ROOT}/app/api/navigation/camera.py; git -C {ROOT} rev-parse HEAD; git -C {ROOT} remote -v',
                'ownership':f'fuser /dev/video0 2>/dev/null; ss -lntp | grep -E ":676[78] "; tail -35 {STAGE}/server.log; ps -p $(cat {STAGE}/pid) -o pid,comm,args',
            }.items():results[label]=command(client,cmd)
        elif args.action=='stage':
            if not args.module:parser.error('--module required for stage')
            results['prepare']=command(client,f'mkdir -p {shlex.quote(STAGE)}; test ! -f {shlex.quote(STAGE+"/pid")} || ! kill -0 $(cat {shlex.quote(STAGE+"/pid")}) 2>/dev/null')
            if results['prepare']['exit_code']:raise RuntimeError('A staged benchmark process already exists')
            with client.open_sftp() as sftp:
                sftp.put(str(args.module),STAGE+'/gstreamer_capture.py')
                with sftp.file(STAGE+'/server.py','w') as stream:stream.write(SERVER)
            results['compile']=command(client,f'{ROOT}/.venv/bin/python -m py_compile {STAGE}/server.py {STAGE}/gstreamer_capture.py')
            if results['compile']['exit_code']:raise RuntimeError('Staged server failed syntax check')
            results['launch']=command(client,f'nohup {ROOT}/.venv/bin/python {STAGE}/server.py > {STAGE}/server.log 2>&1 < /dev/null & echo $! > {STAGE}/pid; cat {STAGE}/pid')
        elif args.action=='stop':
            # Validate the exact process command before terminating our test server.
            results['stop']=command(client,f'if test -f {STAGE}/pid; then p=$(cat {STAGE}/pid); if test -r /proc/$p/cmdline && tr "\\0" " " < /proc/$p/cmdline | grep -F "{STAGE}/server.py" >/dev/null; then kill -TERM "$p"; fi; fi')
        print(json.dumps(results))
    finally:
        client.close();args.output.parent.mkdir(parents=True,exist_ok=True);args.output.write_text(json.dumps(results,indent=2)+'\n')

if __name__=='__main__':main()
