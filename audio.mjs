import fs from 'node:fs'
import path from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {request} from './sources.mjs'
import {search, sourceFor} from './providers.mjs'
import {Temporary,Blocked,errorLine,isLimit,isForbidden,isOffline,isNetwork} from './errors.mjs'

const exec = promisify(execFile)
const exe = path.resolve('.work/yt-dlp.exe')
const sha = data => createHash('sha256').update(data).digest('hex')
const options = {windowsHide:true, timeout:180000, maxBuffer:8*1024*1024}
const safe = s => s.replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/\.+$/, '')
const common = ['--ignore-config','--js-runtimes','node','--no-playlist','--no-warnings','--socket-timeout','20','--retries','2']
export const key = data => sha(JSON.stringify(data)).slice(0,10)

const week = 7*24*3600*1000
export async function setup() {
  await Promise.all(['ffmpeg','ffprobe'].map(bin => exec(bin, ['-version'], options))).catch(() => {
    throw Error('FFmpeg is missing. Install it with: winget install Gyan.FFmpeg, then relaunch PocketMix.')
  })
  fs.mkdirSync('.work', {recursive:true})
  const installed = fs.existsSync(exe)
  if (installed && Date.now()-fs.statSync(exe).mtimeMs < week) return
  try {
    const base = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/'
    const sums = await (await request(base+'SHA2-256SUMS')).text()
    const expected = sums.match(/^([a-f0-9]{64})\s+\*?yt-dlp\.exe\s*$/mi)?.[1]
    if (!expected) throw Error('Could not verify the yt-dlp release.')
    if (!installed || sha(fs.readFileSync(exe)) !== expected) {
      const bytes = Buffer.from(await (await request(base+'yt-dlp.exe', 180000)).arrayBuffer())
      if (sha(bytes) !== expected) throw Error('yt-dlp verification failed. Please retry.')
      fs.writeFileSync(exe+'.tmp', bytes)
      fs.renameSync(exe+'.tmp',exe)
    }
    // The file date records the last check, so this runs once a week.
    fs.utimesSync(exe,new Date(),new Date())
  } catch(e) {
    if (!installed) throw e
    console.warn('Kept the current yt-dlp.', errorLine(e))
  }
}

async function flat(query,signal){
  const {stdout}=await exec(exe,[...common,'--encoding','utf-8','--flat-playlist','--dump-json',query],{...options,timeout:35000,signal})
  return stdout.split(/\r?\n/).filter(Boolean).map(line=>JSON.parse(line))
}

const onYouTube = provider => provider.startsWith('YouTube')
const limited = () => new Blocked('YouTube is limiting this connection.')
const cooldown=new Map()
const failures=new Map()
// One odd answer is normal. Several in a row mean the service is unavailable,
// so leave it alone for a while instead of asking again for every song.
function failed(name,max) {
  const count=(failures.get(name)||0)+1
  failures.set(name,count)
  return count>=max
}

export async function saveTrack(track,dir,signal,lookup=search,saveAudio=download) {
  const tried=new Set()
  const notes=[]
  let temporary=false, offline=0
  track.options=[]
  const attempt=async src=>{
    tried.add(src.url)
    track.status='Saving'
    track.provider=src.provider
    if(!track.manual) track.pendingSource=src.url
    const release=track.release || src.release
    try {
      const file=await saveAudio({...track,release,source:src.url,video:src.video},dir,signal)
      Object.assign(track,{source:src.url,video:src.video,options:[],...(release && {release})})
      delete track.pendingSource
      if(onYouTube(src.provider)) failures.delete('audio')
      return file
    } catch(e) {
      signal.throwIfAborted()
      // Keep pendingSource here: the match is good, only the timing is not.
      if(onYouTube(src.provider) && (isLimit(e) || (isForbidden(e) && failed('audio',3)))) {
        failures.delete('audio')
        throw limited()
      }
      delete track.pendingSource
      throw isForbidden(e) ? new Temporary(errorLine(e,120)) : e
    }
  }
  if (track.manual){
    const src=sourceFor(track.source || track.video)
    if (!src) throw Error('Unsupported source link.')
    try {return await attempt(src)} catch(e) {
      if(isOffline(e)) throw new Blocked('No internet connection.','offline')
      throw !e.blocked && isNetwork(e) ? new Temporary(errorLine(e,200)) : e
    }
  }
  delete track.video
  delete track.source
  const cached=sourceFor(track.pendingSource)
  if(cached){
    try {return await attempt(cached)} catch(e) {
      signal.throwIfAborted()
      if(e.blocked) throw e
    }
  }
  for (const provider of ['YouTube Music','YouTube','SoundCloud']) {
    signal.throwIfAborted()
    track.status='Searching'
    track.provider=provider
    try {
      if (cooldown.get(provider)>Date.now()) throw new Temporary('is taking a break')
      const ranked=await lookup(provider,track,signal,flat)
      failures.delete(provider)
      const top=ranked.find(r=>!r.preview)
      if(top) track.options.push({provider,url:top.url,title:top.title,artist:top.channel,duration:top.duration})
      const choice=ranked.find(r=>r.accepted && !r.preview && !tried.has(r.url))
      if (choice) return await attempt(choice)
      notes.push(provider+': '+(top?.reason || (top?'already tried':ranked.length?'preview only':'no results')))
    } catch(e) {
      signal.throwIfAborted()
      if (e.blocked) throw e
      if (isLimit(e) && provider==='YouTube') throw limited()
      if (isOffline(e)) offline++
      if (isLimit(e) || isForbidden(e) || isNetwork(e)) {
        temporary=true
        if (!cooldown.has(provider) || cooldown.get(provider)<=Date.now()) {
          if (isLimit(e) || (provider!=='YouTube' && failed(provider,5))) {
            cooldown.set(provider,Date.now()+300000)
            failures.delete(provider)
          }
        }
      }
      notes.push(provider+': '+(/DRM/.test(errorLine(e))?'protected, cannot be saved':errorLine(e,120)))
    }
  }
  delete track.provider
  if (offline>=2) throw new Blocked('No internet connection.','offline')
  throw temporary ? new Temporary(notes.join(' · ')) : Error(notes.join(' · '))
}

// Returns a small JPEG, or nothing. A missing cover never fails a song.
async function fetchCover(url,signal) {
  try {
    const link=new URL(url)
    if (link.protocol!=='https:' || !/(^|\.)(scdn\.co|spotifycdn\.com)$/.test(link.hostname)) return
    const data=Buffer.from(await (await request(link.href,10000,signal)).arrayBuffer())
    if (data.length<2000000 && data.readUInt16BE(0)===0xffd8) return data
  } catch {signal?.throwIfAborted()}
}

// Ogg has no picture stream, so covers go into a FLAC picture block comment.
function pictureBlock(jpeg) {
  const number=n=>{const b=Buffer.alloc(4);b.writeUInt32BE(n);return b}
  const mime=Buffer.from('image/jpeg')
  return Buffer.concat([number(3),number(mime.length),mime,number(0),number(0),number(0),number(0),number(0),
    number(jpeg.length),jpeg]).toString('base64')
}

// Volume tags let a player even out songs. The audio itself stays untouched.
async function volumeTags(input,codec,signal) {
  try {
    const {stderr}=await exec('ffmpeg',['-nostdin','-hide_banner','-i',input,'-map','0:a:0','-af','ebur128=peak=true:framelog=quiet','-f','null','-'],{...options,signal})
    const summary=stderr.slice(stderr.lastIndexOf('Summary:'))
    const loudness=Number(summary.match(/I:\s+(-?[\d.]+) LUFS/)?.[1])
    const peak=Number(summary.match(/Peak:\s+(-?[\d.]+) dBFS/)?.[1])
    if (!(loudness>-60)) return {}
    if (codec==='opus') return {R128_TRACK_GAIN:String(Math.round((-23-loudness)*256))}
    return {REPLAYGAIN_TRACK_GAIN:(-18-loudness).toFixed(2)+' dB',
      ...(Number.isFinite(peak) && {REPLAYGAIN_TRACK_PEAK:(10**(peak/20)).toFixed(6)})}
  } catch {signal?.throwIfAborted();return {}}
}

const escapeMeta = s => String(s).replace(/[=;#\\\n]/g,'\\$&')

export async function packageAudio(input, track, dir, signal, cover) {
  const {stdout} = await exec('ffprobe',['-v','error','-select_streams','a:0','-show_entries',
    'stream=codec_name:format=duration','-of','json',input],{...options,signal})
  const info = JSON.parse(stdout)
  const duration = Number(info.format.duration)
  if (!duration || (track.seconds && duration < track.seconds*.8) ||
      (track.seconds && !track.manual && Math.abs(track.seconds-duration) > Math.max(7,Math.min(15,track.seconds*.04)))) {
    throw Error('Track length differs. Check the version manually.')
  }
  const codec = info.streams[0].codec_name
  const ext = {opus:'ogg',aac:'m4a',mp3:'mp3',vorbis:'ogg',flac:'flac'}[codec]
  if (!ext) throw Error('Unsupported audio format')
  const stem = safe(track.artist + ' - ' + track.title).slice(0,96).replace(/[\uD800-\uDBFF]$/,'')
  const file = String(track.number).padStart(4,'0')+' - '+stem+'.'+ext
  const id = randomUUID()
  const tmp = path.join(dir,'.pending-'+id+'.'+ext)
  const meta = path.join(dir,'.pending-'+id+'.txt')
  const art = path.join(dir,'.pending-'+id+'.jpg')
  const tags = {artist:track.artist,title:track.title,album:track.release || track.album,
    // A playlist position is only a sensible track number within the playlist.
    ...(!track.release && {track:track.number}), ...await volumeTags(input,codec,signal)}
  try {
    // A file, because an embedded cover is too long for a Windows command line.
    if (cover && ext==='ogg') tags.METADATA_BLOCK_PICTURE=pictureBlock(cover)
    fs.writeFileSync(meta,';FFMETADATA1\n'+Object.entries(tags).map(([k,v])=>k+'='+escapeMeta(v)+'\n').join(''))
    const picture = cover && ext!=='ogg'
    if (picture) fs.writeFileSync(art,cover)
    await exec('ffmpeg',['-nostdin','-v','error','-y','-i',input,'-f','ffmetadata','-i',meta,...(picture?['-i',art]:[]),
      '-map','0:a:0',...(picture?['-map','2:v:0','-disposition:v:0','attached_pic']:[]),
      '-map_metadata','1','-map_metadata:s:a:0','-1','-map_chapters','-1','-c','copy',tmp],{...options,signal})
    fs.renameSync(tmp,path.join(dir,file))
  } finally {for (const f of [tmp,meta,art]) fs.rmSync(f,{force:true})}
  return file
}

export async function download(track, dir, signal) {
  const work = fs.mkdtempSync('.work/song-')
  try {
    const {stdout} = await exec(exe,[...common,'--no-simulate','--quiet','--print','after_move:filepath',
      '--encoding','utf-8','-f',track.video?'ba[acodec^=opus]/ba[ext=m4a]/ba':'ba/b',
      '-o',path.resolve(work,'audio.%(ext)s'),track.source],{...options,signal})
    const file = stdout.trim().split(/\r?\n/).at(-1)
    if (!file || path.dirname(path.resolve(file)) !== path.resolve(work)) throw Error('Missing audio file')
    return await packageAudio(file, track, dir, signal, await fetchCover(track.cover,signal))
  } finally {
    fs.rmSync(work,{recursive:true,force:true,maxRetries:2})
  }
}

export function writeList(dir, tracks) {
  const complete = tracks.filter(t=>t.file)
  const m3u = complete.map(t=>'#EXTINF:'+(Math.round(t.seconds)||-1)+','+t.artist+' - '+t.title+'\n'+t.file)
  fs.writeFileSync(path.join(dir,'PocketMix.m3u8'), '#EXTM3U\n'+m3u.join('\n')+'\n')
}
