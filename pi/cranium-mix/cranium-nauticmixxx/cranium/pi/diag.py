"""Read-only connection evidence captured on the Pi during an offline update."""
from pathlib import Path
import stat
import subprocess


def capture():
    devices=[]
    for entry in sorted(Path('/sys/bus/usb/devices').glob('*')):
        if not (entry/'idVendor').exists():
            continue
        fields={'sysfs_path':entry.name}
        for name in ('idVendor','idProduct','manufacturer','product'):
            try:
                fields[name]=(entry/name).read_text().strip()
            except OSError:
                pass
        if fields:
            devices.append(fields)
    evidence={'usb_devices':devices,'audio':{},'midi_nodes':[]}
    for name in ('usb-startup.json','usb-startup.previous.json'):
        try:
            with (Path('/boot/firmware/CNUPDATE')/name).open() as stream:
                evidence[name]=stream.read(32768)
        except OSError:pass
    for name,path in [('cards','/proc/asound/cards'),('sequencer','/proc/asound/seq/clients')]:
        try:
            evidence['audio'][name]=Path(path).read_text()
        except OSError as error:
            evidence['audio'][name]=str(error)
    for node in sorted(Path('/dev/snd').glob('midi*')):
        value=node.stat()
        evidence['midi_nodes'].append({'name':node.name,'mode':stat.filemode(value.st_mode),'uid':value.st_uid,'gid':value.st_gid})
    evidence['saved_software_audio_levels']={}
    try:
        profile=Path('/home/pi/.cranium-nauticmixxx/mixxx.cfg')
        if not profile.is_symlink():
            with profile.open() as stream:lines=stream.read(65536).splitlines()
            group=''
            for line in lines:
                line=line.strip()
                if line.startswith('['):group=line;continue
                if group not in ('[Master]','[Main]','[Channel1]','[Channel2]'):continue
                fields=line.split(maxsplit=1)
                if len(fields)==2 and fields[0] in ('gain','volume','pregain','headGain','headMix','booth_gain'):
                    try:evidence['saved_software_audio_levels'][group+' '+fields[0]]=float(fields[1])
                    except ValueError:pass
    except OSError:pass
    # Capture actual hardware output levels BEFORE the new launcher caps any
    # positive headphone boost. Read only; never raise an unknown device level.
    if 'bcm2835 Headphones' in evidence['audio'].get('cards',''):
        evidence['analog_mixer']={}
        for control in ('Headphone','PCM'):
            try:
                result=subprocess.run(['amixer','-c','Headphones','sget',control],capture_output=True,text=True,timeout=3)
                evidence['analog_mixer'][control]={'code':result.returncode,'text':(result.stdout+result.stderr)[-4000:]}
                if result.returncode==0:break
            except (OSError,subprocess.TimeoutExpired):evidence['analog_mixer'][control]={'status':'unavailable'}
    # Bounded diagnostic copies before replacing the app. Never touch music USBs.
    evidence['previous_app']={}
    for name in ('startup-performance.json','performance.json','nauticmixxx.log','media.log'):
        path=Path('/home/pi/.local/state/cranium')/name
        try:
            if path.is_symlink():continue
            with path.open('rb') as stream:
                stream.seek(0,2);stream.seek(max(0,stream.tell()-262144))
                evidence['previous_app'][name]=stream.read(262144).decode('utf-8','replace')
        except OSError:pass
    for name,command in [('throttling',['vcgencmd','get_throttled']),
                         ('kernel',['dmesg','--level=err,warn']),
                         ('previous_boot_kernel',['journalctl','-k','-b','-1','--no-pager','-n','100'])]:
        try:
            result=subprocess.run(command,capture_output=True,text=True,timeout=3)
            evidence[name]={'code':result.returncode,'text':(result.stdout+result.stderr)[-24000:]}
        except (OSError,subprocess.TimeoutExpired):evidence[name]={'status':'unavailable'}
    return evidence
