import fs from 'node:fs'
import path from 'node:path'
import {pipeline} from 'node:stream/promises'

const formats=new Map(Object.entries({
  '.ogg':'audio/ogg', '.m4a':'audio/mp4', '.flac':'audio/flac', '.mp3':'audio/mpeg'
}))

// The tags written by packageAudio are near the beginning of the file.
// Strip Ogg page headers before decoding its base64 picture comment.
export async function artwork(file,ext) {
  const handle=await fs.promises.open(file,'r')
  try {
    const buffer=Buffer.alloc(512*1024)
    const {bytesRead}=await handle.read(buffer)
    let data=buffer.subarray(0,bytesRead)
    // MP4 stores the cover in the moov atom, usually after the audio.
    if(ext==='.m4a' && bytesRead===buffer.length){
      const {size}=await handle.stat()
      const tail=Buffer.alloc(buffer.length)
      await handle.read(tail,0,tail.length,size-tail.length)
      data=tail.includes('covr')?tail:data
    }
    if (ext==='.ogg') {
      const packets=[]
      let i=0
      while(i+27<data.length && data.toString('ascii',i,i+4)==='OggS'){
        const start=i+27+data[i+26]
        i=start+data.subarray(i+27,start).reduce((sum,n)=>sum+n,0)
        packets.push(data.subarray(start,i))
      }
      const tag=Buffer.concat(packets).toString('latin1').match(/METADATA_BLOCK_PICTURE=([a-z0-9+/=]+)/i)
      if (!tag) return
      data=Buffer.from(tag[1],'base64')
    }
    const start=data.indexOf(Buffer.from([255,216,255]))
    const end=data.indexOf(Buffer.from([255,217]),start+3)
    if(start>=0 && end>start)return data.subarray(start,end+2)
  } finally {await handle.close()}
}

export function byteRange(range,size){
  const match=/^bytes=(\d*)-(\d*)$/.exec(range)
  if (!match || (!match[1] && !match[2])) return
  const start=match[1]?Number(match[1]):Math.max(size-Number(match[2]),0)
  const end=match[1] && match[2]?Math.min(Number(match[2]),size-1):size-1
  if(start<=end)return {start,end}
}

export async function serveMedia(req,res,dir,state){
  const url=new URL(req.url,'http://localhost')
  const match=/^\/media\/(audio|cover)\/(\d+)$/.exec(url.pathname)
  const track=match && state.tracks[Number(match[2])-1]
  const name=track?.file
  const ext=name && path.extname(name).toLowerCase()
  const missing=()=>{res.writeHead(404);res.end()}
  // Only expose saved files in this mix, including after an import/reorder.
  if(!dir || !formats.has(ext) || /[\\/:\0]/.test(name) ||
     url.searchParams.get('mix')!==state.folder || url.searchParams.get('file')!==name) return missing()
  const file=path.join(dir,name)
  res.setHeader('Cross-Origin-Resource-Policy','same-origin')
  res.setHeader('X-Content-Type-Options','nosniff')
  try {
    const stat=await fs.promises.lstat(file)
    if(!stat.isFile() || !stat.size)return missing()
    if(match[1]==='cover'){
      const jpeg=await artwork(file,ext)
      if(!jpeg)return missing()
      res.writeHead(200,{'Content-Type':'image/jpeg','Content-Length':jpeg.length})
      return res.end(req.method==='HEAD'?undefined:jpeg)
    }
    const size=stat.size
    const range=req.headers.range
    const bounds=range?byteRange(range,size):{start:0,end:size-1}
    res.setHeader('Accept-Ranges','bytes')
    if(!bounds){res.writeHead(416,{'Content-Range':'bytes */'+size});return res.end()}
    const {start,end}=bounds
    if(range)res.setHeader('Content-Range','bytes '+start+'-'+end+'/'+size)
    res.writeHead(range?206:200,{'Content-Type':formats.get(ext),'Content-Length':end-start+1})
    if(req.method==='HEAD')return res.end()
    await pipeline(fs.createReadStream(file,bounds),res)
  } catch {
    if(res.headersSent)res.destroy()
    else missing()
  }
}
