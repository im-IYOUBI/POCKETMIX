import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import {execFile} from 'node:child_process'
import {parallelism,processQueue} from './queue.mjs'
import {loadTracks, resolveTrack, rememberTracks} from './sources.mjs'
import {setup, saveTrack, key, writeList} from './audio.mjs'
import {sourceFor} from './providers.mjs'
import {readQueue,findQueue,mergeQueue,deservesRetry,copySaved} from './library.mjs'
import {startSharing} from './share.mjs'
import {errorLine} from './errors.mjs'
import {createHash} from 'node:crypto'
import {serveMedia} from './media.mjs'

process.chdir(import.meta.dirname)
const root = path.resolve('Phone Music')
const state = {app:'PocketMix', media:true, tracks:[], name:'Offline mix', link:'', busy:false, message:'', limited:false, share:null}
let controller, dir, cache, removed = [], sharing
let preparing = false

function queues() {
  if (!fs.existsSync('.work')) return []
  return fs.readdirSync('.work').filter(f=>/^[a-f0-9]{10}\.json$/.test(f))
    .map(f=>({file:'.work/'+f,mtime:fs.statSync('.work/'+f).mtimeMs})).sort((a,b)=>b.mtime-a.mtime)
    .flatMap(({file})=>{
      try {
        const folder='Mix '+path.basename(file,'.json')
        return [{...readQueue(file),file,folder,dir:path.join(root,folder)}]
      } catch(e) {console.warn('Skipped unreadable queue',file);return []}
    })
}
const missing = (t,folder) => t.file && !fs.existsSync(path.join(folder,t.file))

function restore() {
  const all=queues()
  for (const q of all) rememberTracks(q.tracks)
  const q=all.find(q=>fs.existsSync(q.dir))
  if (!q) return
  let again=0
  q.tracks.forEach((t,i)=>{
    t.number=i+1
    if (missing(t,q.dir)) delete t.file
    if (t.file) t.status='Saved'
    else if (t.status!=='Review') Object.assign(t,{status:'Queued',error:''})
    else if (deservesRetry(t)) {again++;Object.assign(t,{status:'Queued',error:''})}
  })
  dir=q.dir
  cache=q.file
  removed=q.removed
  Object.assign(state,{tracks:q.tracks,folder:q.folder,name:q.name,link:q.link || '',
    message:'Restored saved queue'+(again?'. '+again+' skipped songs will be searched again':''),
    limited:q.limited ?? q.tracks.length===100})
}

const save = () => {
  fs.writeFileSync(cache+'.tmp',JSON.stringify({name:state.name,link:state.link,limited:state.limited,tracks:state.tracks,removed}))
  fs.renameSync(cache+'.tmp',cache)
  writeList(dir,state.tracks)
}

async function load(job,signal) {
  const {tracks, name, limited} = await loadTracks(job)
  if (!tracks.length) throw Error('No tracks found. Try importing all tracks from Spotify desktop.')
  rememberTracks(tracks)
  signal.throwIfAborted()
  const link=job.id ? 'https://open.spotify.com/playlist/'+job.id : ''
  const old=findQueue(tracks,{link,limited},queues())
  const hash=key(tracks.map(t=>t.id || [t.artist,t.title,t.seconds]))
  const folder=old?.folder || 'Mix '+hash
  const merged=old ? mergeQueue(tracks,old,limited) : {tracks,removed:[]}
  // Keep a real playlist name when the same songs are pasted later.
  const title=(link && name) || old?.name || name || 'Offline mix'
  fs.mkdirSync('.work',{recursive:true})
  fs.mkdirSync(path.join(root,folder),{recursive:true})
  dir=path.join(root,folder)
  cache=old?.file || '.work/'+hash+'.json'
  removed=merged.removed
  merged.tracks.forEach((t,i)=>{
    if (missing(t,dir)) delete t.file
    Object.assign(t,{number:i+1,album:title,status:t.file?'Saved':'Queued',error:''})
    delete t.attempts
  })
  // A longer import already on disk is not limited by the 100 visible songs.
  Object.assign(state,{name:title,link:link || old?.link || '',limited:!!limited && merged.tracks.length<=tracks.length,tracks:merged.tracks,folder})
  save()
}

function describe(stats) {
  const left=state.tracks.filter(t=>!t.file && t.status==='Queued').length
  if (stats.hold) {
    const at=new Date(stats.hold.until).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})
    return (stats.hold.reason==='offline'?'No internet connection':'The music service asked us to slow down')+'. Nothing is skipped. Continuing at '+at
  }
  if (stats.active.length) return 'Working on '+stats.active.map(n=>'#'+n).join(', ')
  if (stats.delayed) return 'Waiting a few minutes before retrying '+left+(left===1?' song':' songs')
  return left ? 'Starting the next song' : 'Finishing'
}

async function run(job,limit) {
  Object.assign(state,{limit:parallelism(limit),stats:null,busy:true,message:job?'Reading your playlist...':'Starting...',error:''})
  controller = new AbortController()
  const signal = controller.signal
  try {
    if (job) {
      preparing = true
      await load(job,signal)
      preparing = false
    }
    if (state.tracks.some(t=>!t.file && t.status==='Queued')) {
      state.message = 'Checking audio tools...'
      await setup()
      signal.throwIfAborted()
    }
    const others=queues().filter(q=>q.dir!==dir)
    await processQueue({
      tracks:state.tracks,limit:state.limit,signal,resolve:resolveTrack,save,
      download:async(track,signal)=>{
        delete track.phone
        return (!track.manual && copySaved(track,dir,others)) || await saveTrack(track,dir,signal)
      },
      report:stats=>{
        state.stats=stats
        state.error=stats.saveError?'Could not save queue progress or playlist. '+stats.saveError:''
        if (!signal.aborted) state.message=describe(stats)
      }
    })
    state.message = state.tracks.every(t=>t.file) ? 'Ready to copy to your phone' : 'Finished with skipped tracks'
  } catch(e) {
    if (!signal.aborted) {
      state.error=errorLine(e)
      state.message=preparing ? 'Could not import playlist' : 'Download stopped'
      if (preparing) state.error+=' Try Import tracks.'
    }
  } finally {
    if (signal.aborted) state.message='Paused'
    state.stats=null
    state.busy=false
    preparing=false
  }
}

function requeue() {
  for (const t of state.tracks) {
    if (t.file || t.status!=='Review') continue
    // A chosen link that failed should not block the normal search forever.
    for (const k of ['manual','source','video','provider','pendingSource','attempts']) delete t[k]
    Object.assign(t,{status:'Queued',error:'',options:[]})
  }
}

async function action(url,body) {
  if (url==='/folder') {
    fs.mkdirSync(root,{recursive:true})
    execFile('explorer.exe',[dir || root],{windowsHide:true},()=>{})
  } else if (url==='/pause') {
    controller?.abort()
    if (state.busy) state.message='Pausing...'
  } else if (url==='/share') {
    if (preparing) throw Error('Wait for the playlist to finish loading.')
    if (!state.tracks.some(t=>t.file)) throw Error('Save some songs first.')
    if (sharing) return
    sharing=startSharing({
      mix:()=>({dir,folder:state.folder,name:state.name,tracks:state.tracks}),
      sent:tracks=>{for(const t of tracks)t.phone=true;try{save()}catch{}},
      stopped:()=>{sharing=null;state.share=null}
    })
    try {
      const current=sharing
      const links=(await current).links
      if (sharing===current) state.share=links
    } catch(e) {sharing=null;throw e}
  } else if (url==='/unshare') {
    (await sharing)?.stop()
  } else if (url==='/requeue' && state.tracks.length) {
    requeue()
    if (!state.busy) void run(null,body.limit)
  } else if (url==='/fix') {
    const t=state.tracks[body.number-1]
    const src=sourceFor(body.video)
    if (!src || !t || t.file) throw Error('Use a full public track link from YouTube, SoundCloud, Bandcamp, Audius, Audiomack or Jamendo.')
    if (state.busy && t.status!=='Review') throw Error('This song is already in progress.')
    delete t.pendingSource
    delete t.attempts
    Object.assign(t,{video:src.video,source:src.url,provider:src.provider,manual:true,status:'Queued',error:''})
    save()
  } else if (state.busy) {
    throw Error('A download is already running.')
  } else if (url==='/start') {
    if (sharing) throw Error('Stop phone sharing before importing a playlist.')
    const id = String(body.url).match(/^https:\/\/open\.spotify\.com\/(?:intl-[\w-]+\/)?playlist\/([a-zA-Z0-9]{22})(?:[/?#]|$)/)?.[1]
    if (!(id || body.csv || body.pasted)) throw Error('Enter a Spotify playlist link or import songs.')
    void run({id,csv:body.csv,pasted:body.pasted},body.limit)
  } else if (url==='/resume' && state.tracks.length) {
    void run(null,body.limit)
  } else throw Error('Invalid request')
}

const server=http.createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store')
  res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'")
  try {
    const host='127.0.0.1:'+server.address().port
    if (req.headers.host!==host) throw Error('Local requests only')
    if (req.method==='GET' && req.url==='/') {
      res.setHeader('Content-Type','text/html; charset=utf-8')
      return res.end(fs.readFileSync('app.html'))
    }
    if (req.method==='GET' && req.url==='/favicon.ico') {res.writeHead(204);return res.end()}
    if (['GET','HEAD'].includes(req.method) && req.url.startsWith('/media/')) {
      return await serveMedia(req,res,dir,state)
    }
    res.setHeader('Content-Type','application/json')
    if (req.method==='GET' && req.url==='/state') {
      const data=JSON.stringify(state)
      const tag='"'+createHash('sha256').update(data).digest('hex')+'"'
      res.setHeader('ETag',tag)
      if (req.headers['if-none-match']===tag) {res.writeHead(304);return res.end()}
      return res.end(data)
    }
    if (req.method!=='POST' || req.headers.origin!=='http://'+host || req.headers['content-type']!=='application/json') {
      res.writeHead(403); return res.end('{}')
    }
    let data=''
    req.setEncoding('utf8')
    for await (const part of req) {
      data+=part
      if (data.length>12000000) throw Error('Import is too large')
    }
    await action(req.url,JSON.parse(data))
    res.end('{}')
  } catch(e) { res.writeHead(400);res.end(JSON.stringify({error:e.message})) }
})

const openPage = url => {
  if (!process.argv.includes('--no-browser')) execFile('rundll32.exe',['url.dll,FileProtocolHandler',url],{windowsHide:true},()=>{})
}
// A fixed address keeps the page settings and reveals a second copy.
const port = Number(process.env.POCKETMIX_PORT) || 47321
function ready() {
  if (server.address().port===port) {
    // This is the only copy, so unfinished downloads here are leftovers.
    for (const f of fs.existsSync('.work') ? fs.readdirSync('.work') : [])
      if (/^song-\w{6}$/.test(f)) try {fs.rmSync('.work/'+f,{recursive:true,force:true})} catch {}
  }
  const url='http://127.0.0.1:'+server.address().port
  console.log('PocketMix is running at '+url+'\nKeep this window open until the download finishes.')
  openPage(url)
}
server.once('error',async e=>{
  if (e.code!=='EADDRINUSE' && e.code!=='EACCES') throw e
  const url='http://127.0.0.1:'+port
  const other=await fetch(url+'/state',{signal:AbortSignal.timeout(4000)}).then(r=>r.json()).catch(()=>null)
  if (other?.app==='PocketMix') {
    console.log('PocketMix is already open at '+url)
    openPage(url)
  } else server.listen(0,'127.0.0.1',ready)
})
restore()
server.listen(port,'127.0.0.1',ready)
