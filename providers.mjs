import {musicRows,rankMatches} from './sources.mjs'
import {Temporary} from './errors.mjs'

const ytId = /^[a-zA-Z0-9_-]{11}$/
export function sourceFor(value) {
  if (!value || typeof value!=='string') return
  if (ytId.test(value)) return {provider:'YouTube',url:'https://www.youtube.com/watch?v='+value,video:value}
  let link
  try { link=new URL(value) } catch {return}
  const host=link.hostname.replace(/^(www|m)\./,'')
  if (!['https:','http:'].includes(link.protocol) || link.port || link.username || link.password) return
  const path=link.pathname
  if (['youtu.be','youtube.com','music.youtube.com'].includes(host)) {
    const id=host==='youtu.be'?path.slice(1):link.searchParams.get('v')
    if (ytId.test(id)) return sourceFor(id)
    return
  }
  let provider
  if (host==='soundcloud.com' && /^\/[\w-]+\/[\w-]+\/?$/.test(path)) provider='SoundCloud'
  if (/^[\w-]+\.bandcamp\.com$/.test(host) && /^\/track\/[\w-]+\/?$/.test(path)) provider='Bandcamp'
  if (host==='audiomack.com' && /^\/[\w-]+\/song\/[\w-]+\/?$/.test(path)) provider='Audiomack'
  if (host==='audius.co' && /^\/[\w-]+\/[\w-]+\/?$/.test(path)) provider='Audius'
  if (host==='jamendo.com' && /^\/(?:\w{2}\/)?track\/\d+\/[\w-]+\/?$/.test(path)) provider='Jamendo'
  if (provider) return {provider,url:'https://'+host+path}
}

async function musicSearch(query,signal){
  const clientVersion='1.'+new Date().toISOString().slice(0,10).replaceAll('-','')+'.01.00'
  const response=await fetch('https://music.youtube.com/youtubei/v1/search?prettyPrint=false',{
    method:'POST',signal,headers:{'Content-Type':'application/json',Origin:'https://music.youtube.com'},
    body:JSON.stringify({query,params:'EgWKAQIIAWoMEA4QChADEAQQCRAF',
      context:{client:{clientName:'WEB_REMIX',clientVersion,hl:'en'}}})
  })
  if (!response.ok) throw Error('HTTP '+response.status)
  return musicRows(await response.json())
}

export function candidates(provider, rows) {
  const out=[]
  for (const r of rows) {
    if (/preview|snippet|teaser/i.test(r.title) || r.availability==='premium_only') continue
    let src
    if (provider==='YouTube' || provider==='YouTube Music') src=sourceFor(r.id)
    else for(const link of [r.webpage_url,r.original_url,r.url]){
      src=sourceFor(link)
      if(src?.provider===provider) break
    }
    if (!src || (src.provider!==provider && !(provider==='YouTube Music' && src.provider==='YouTube'))) continue
    out.push({...src,provider,title:r.title,channel:r.channel || r.uploader || r.artist || r.artists?.join(', '),
      duration:r.duration || r.duration_string,release:r.release,live_status:r.live_status,is_live:r.is_live,music:provider==='YouTube Music'})
  }
  return out
}

export async function search(provider,track,signal,flat){
  const artist=track.artist.split(/,\s*|;/)[0]
  const query=artist+' '+track.title
  let rows
  if(provider==='YouTube Music') {
    rows=await musicSearch(query,AbortSignal.any([signal,AbortSignal.timeout(10000)]))
    // It answers real searches with loose matches, so nothing at all means
    // the search itself failed rather than that the song does not exist.
    if(!rows.length) throw new Temporary('gave an empty answer')
  } else {
    rows=await flat((provider==='SoundCloud'?'scsearch12:':'ytsearch15:')+query,signal)
  }
  return rankMatches(track,candidates(provider,rows))
}
