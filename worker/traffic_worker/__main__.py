import argparse
import asyncio
import json
import os
import re
import sqlite3
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

import cv2
import httpx
import numpy as np
from ultralytics import YOLO

class VideoFileSource:
    def __init__(self, path):
        self.path = Path(path)
        self.capture = cv2.VideoCapture(str(path))
        self.fps = self.capture.get(cv2.CAP_PROP_FPS)
        if not self.capture.isOpened() or not np.isfinite(self.fps) or self.fps <= 0:
            raise ValueError('Cannot open video or video has invalid FPS')
    def __iter__(self):
        index = 0
        try:
            while True:
                ok, frame = self.capture.read()
                if not ok: break
                yield index, index / self.fps, frame
                index += 1
        finally:
            self.capture.release()

class Outbox:
    def __init__(self, path):
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(path)
        self.db.execute('CREATE TABLE IF NOT EXISTS outbox (id TEXT PRIMARY KEY, payload TEXT NOT NULL)')
        self.db.commit()
    def add(self, event):
        self.db.execute('INSERT OR IGNORE INTO outbox VALUES (?,?)', (event['event_id'], json.dumps(event)))
        self.db.commit()
    async def flush(self, client, base, headers):
        while True:
            rows = self.db.execute('SELECT id,payload FROM outbox ORDER BY rowid LIMIT 100').fetchall()
            if not rows: return
            try:
                response = await client.post(base + '/telemetry/events/batch', json={'events':[json.loads(row[1]) for row in rows]}, headers=headers)
                response.raise_for_status()
                acknowledged = {x['event_id'] for x in response.json()['results'] if x['status'] in ('created','duplicate')}
                acknowledged.intersection_update(row[0] for row in rows)
                if not acknowledged: return
                self.db.executemany('DELETE FROM outbox WHERE id=?', [(row[0],) for row in rows if row[0] in acknowledged])
                self.db.commit()
            except (httpx.HTTPError, ValueError, KeyError) as exc:
                print(f'Outbox retained for retry: {exc}', flush=True)
                return

def point_world(matrix, point):
    return cv2.perspectiveTransform(np.array([[point]], dtype=np.float32), matrix)[0,0]

def side(line, point):
    a,b=line
    return (b[0]-a[0])*(point[1]-a[1])-(b[1]-a[1])*(point[0]-a[0])

def stamp(base, seconds):
    return (base + timedelta(seconds=seconds)).isoformat(timespec='milliseconds').replace('+00:00','Z')

def ocr_plate(frame, box, detector, reader, evidence, intersection, event_id, captured):
    if detector is None: return None
    x1,y1,x2,y2=map(int,box); h,w=frame.shape[:2]
    x1,y1,x2,y2=max(0,x1),max(0,y1),min(w,x2),min(h,y2)
    crop=frame[y1:y2,x1:x2]
    if crop.size == 0: return None
    results=detector.predict(crop,verbose=False)
    if not results or not len(results[0].boxes): return None
    boxes=results[0].boxes
    best=int(boxes.conf.argmax().item()); px1,py1,px2,py2=map(int,boxes.xyxy[best].tolist())
    plate=crop[max(0,py1):max(0,py2),max(0,px1):max(0,px2)]
    if plate.size == 0: return None
    words=reader.readtext(plate,detail=1)
    if not words: return None
    raw=''.join(str(word[1]) for word in words); text=re.sub(r'[^A-Z0-9]','',raw.upper())
    if not text: return None
    confidence=float(sum(float(word[2]) for word in words)/len(words))
    date=captured[:10]; folder=Path(evidence)/date/intersection; folder.mkdir(parents=True,exist_ok=True)
    filename=event_id+'_plate.jpg'
    if not cv2.imwrite(str(folder/filename),plate): raise OSError('Could not write plate evidence')
    return {'text':text,'raw_text':raw,'confidence':confidence,'is_valid_format':bool(re.fullmatch(os.getenv('PLATE_REGEX',r'[A-Z0-9]{5,10}'),text)),'snapshot_url':f'/api/v1/evidences/{date}/{intersection}/{filename}'}

async def run(args):
    worker=os.environ['WORKER_ID']; token=os.environ['WORKER_TOKEN']; intersection=os.environ['INTERSECTION_ID']; camera=os.environ['CAMERA_ID']
    if not re.fullmatch(r'[\w-]+',intersection): raise ValueError('Invalid intersection ID')
    config=json.loads(Path(args.calibration).read_text(encoding='utf-8'))
    image=np.asarray(config['imagePoints'],dtype=np.float32); world=np.asarray(config['worldPoints'],dtype=np.float32); line=config['exitLine']
    if image.shape!=(4,2) or world.shape!=(4,2) or np.asarray(line).shape!=(2,2): raise ValueError('Calibration requires four image/world pairs and two exit points')
    matrix=cv2.getPerspectiveTransform(image,world)
    if abs(np.linalg.det(matrix))<1e-12: raise ValueError('Degenerate homography')
    start=datetime.fromisoformat(args.start_time.replace('Z','+00:00')) if args.start_time else datetime.now(timezone.utc)
    if start.tzinfo is None: raise ValueError('Start time must include timezone')
    start=start.astimezone(timezone.utc)
    source=VideoFileSource(args.video); model=YOLO(args.model)
    plate_detector=YOLO(args.plate_model) if args.plate_model else None
    reader=None
    if plate_detector:
        import easyocr
        reader=easyocr.Reader(['en'],gpu=False)
    outbox=Outbox(args.outbox); states={}; completed=set(); api=os.getenv('API_URL','http://localhost:3001/api/v1'); headers={'X-Worker-Id':worker,'X-Worker-Token':token}
    types={2:'CAR',3:'MOTORCYCLE',5:'BUS',7:'TRUCK'}
    async with httpx.AsyncClient(timeout=10) as client:
        await outbox.flush(client,api,headers)
        for index,seconds,frame in source:
            result=model.track(frame,persist=True,tracker='bytetrack.yaml',classes=list(types),verbose=False)[0]
            if result.boxes.id is None:
                if index % 150 == 0: await outbox.flush(client,api,headers)
                continue
            for box,identifier,cls,conf in zip(result.boxes.xyxy.cpu().numpy(),result.boxes.id.cpu().numpy(),result.boxes.cls.cpu().numpy(),result.boxes.conf.cpu().numpy()):
                track=int(identifier)
                if track in completed: continue
                point=((float(box[0])+float(box[2]))/2,float(box[3])); position=point_world(matrix,point); current_side=side(line,point)
                s=states.get(track)
                if s is None:
                    states[track]={'first':seconds,'world':position,'side':current_side,'frames':1,'type':types.get(int(cls),'UNKNOWN'),'confidence':float(conf)}
                    continue
                s['frames']+=1
                if s['side']*current_side < 0:
                    elapsed=seconds-s['first']; distance=float(np.linalg.norm(position-s['world'])); event_id=str(uuid.uuid4()); captured=stamp(start,seconds)
                    event={'event_id':event_id,'worker_id':worker,'intersection_id':intersection,'camera_id':camera,'source_mode':'VIDEO_FILE','source_file':source.path.name,'video_time_sec':seconds,'captured_at':captured,'tracking':{'track_id':track,'frames_observed':s['frames'],'entry_at':stamp(start,s['first']),'exit_at':captured},'vehicle':{'type':s['type'],'confidence':s['confidence']}}
                    if elapsed>0 and np.isfinite(distance): event['speed']={'value_kmh':distance/elapsed*3.6,'method':'homography','distance_meters':distance,'elapsed_seconds':elapsed,'confidence':min(1.0,s['frames']/10)}
                    plate=ocr_plate(frame,box,plate_detector,reader,os.getenv('EVIDENCE_DIR','evidences'),intersection,event_id,captured)
                    if plate: event['plate']=plate
                    outbox.add(event); completed.add(track); del states[track]
                else: s['side']=current_side
            if index % 150 == 0: await outbox.flush(client,api,headers)
        await outbox.flush(client,api,headers)
        print('Pending events:',outbox.db.execute('SELECT count(*) FROM outbox').fetchone()[0],flush=True)

def main():
    parser=argparse.ArgumentParser(); parser.add_argument('video'); parser.add_argument('--calibration',required=True); parser.add_argument('--start-time',help='Capture start ISO 8601 with timezone; defaults to processing start'); parser.add_argument('--model',default='yolo11n.pt'); parser.add_argument('--plate-model',default=os.getenv('PLATE_MODEL')); parser.add_argument('--outbox',default='/data/outbox.db'); args=parser.parse_args(); asyncio.run(run(args))
if __name__=='__main__': main()
