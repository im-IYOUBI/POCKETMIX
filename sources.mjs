import fs from 'node:fs'
import {Temporary,Blocked,isOffline} from './errors.mjs'

const read = name => fs.readFileSync(name, 'utf8').replace(/^\uFEFF/, '')
const clean = s => String(s ?? '').replace(/[\x00-\x1f]/g, ' ').trim()
const trackId = s => s?.match(/(?:spotify:track:|open\.spotify\.com\/(?:intl-[\w-]+\/)?track\/)([A-Za-z0-9]{22})/)?.[1]

export async function request(url, timeout = 25000, parent) {
  const timer=AbortSignal.timeout(timeout)
  const response = await fetch(url, {signal:parent?AbortSignal.any([timer,parent]):timer, headers: {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
    'Accept-Language': 'en-US,en;q=0.9'
  }}).catch(e => { throw isOffline(e) ? new Blocked('No internet connection.','offline') : new Temporary(new URL(url).hostname + ' ' + (e.cause?.code || e.message)) })
  if (!response.ok) {
    const text=new URL(url).hostname + ' HTTP ' + response.status
    if (response.status===429) throw new Blocked(text)
    throw response.status>=500 ? new Temporary(text) : Error(text)
  }
  return response
}

export function parseEmbed(html) {
  const data = html.match(/<script\b[^>]*\bid=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i)
  if (!data) throw Error('No Spotify data. Check whether the playlist is public.')
  const props = JSON.parse(data[1]).props?.pageProps
  const entity = props?.state?.data?.entity ?? props?.data?.entity
  if (!entity) throw Error('Spotify did not return this item.')
  return entity
}

export function toTrack(item) {
  const title = clean(item.title || item.name)
  const artist = clean(item.artists?.map(a => a.name).join(', ') || item.subtitle)
  const ms = Number(item.duration?.totalMilliseconds ?? item.duration ?? item.durationMs)
  const images = item.visualIdentity?.image || []
  const cover = (images.find(i => i.maxWidth === 300) || images[0])?.url
  return {title, artist, seconds: ms > 0 ? ms / 1000 : null, id: trackId(item.uri), ...(cover && {cover})}
}

async function embed(kind, id, signal) {
  return parseEmbed(await (await request('https://open.spotify.com/embed/' + kind + '/' + id,25000,signal)).text())
}

// Accept quoted fields, embedded commas and doubled quotes in a Spotify CSV export.
export function importCsv(text) {
  const rows = []
  let row = [], field = '', quoted = false
  for (let i = 0; i <= text.length; i++) {
    const c = text[i] ?? '\n'
    if (c === '"') {
      if (quoted && text[i + 1] === '"') { field += '"'; i++ }
      else quoted = !quoted
    } else if (!quoted && (c === ',' || c === '\n')) {
      row.push(clean(field))
      field = ''
      if (c === '\n') {
        if (row.some(Boolean)) rows.push(row)
        row = []
      }
    } else field += c
  }
  const header = rows.shift()?.map(s => s.toLowerCase()) || []
  const title = header.indexOf('track name')
  const artist = header.findIndex(s => /^artist(s| name\(s\)| name)?$/.test(s))
  if (quoted || title < 0 || artist < 0) throw Error('Expected Track Name and Artist Name(s) columns in playlist.csv.')
  const albumName = header.indexOf('album name'), image = header.indexOf('album image url')
  return rows.map(r => ({
    ...(r[albumName] && {release: r[albumName]}), ...(r[image] && {cover: r[image]}),
    title: r[title], artist: r[artist]?.replace(/;\s*/g, ', '),
    seconds: Number(r[header.indexOf('duration (ms)')]) / 1000 || null,
    id: trackId(r[header.indexOf('track uri')])
  }))
}


export async function loadTracks({id, csv, pasted}) {
  if (csv) return {name:'Imported playlist', tracks:importCsv(csv)}
  if (pasted) {
    const tracks = pasted.split(/\r?\n/).map(clean).filter(Boolean).map(line => {
      const id = trackId(line)
      if (id) return {id}
      const parts = line.split(' - ')
      if (parts.length < 2) throw Error('Paste Spotify track links or Artist - Title, one per line.')
      return {artist: parts.shift(), title: parts.join(' - ')}
    })
    return {name:'Imported playlist', tracks}
  }
  const list = await embed('playlist', id)
  const tracks = (list.trackList || []).map(toTrack)
  return {name:clean(list.title || list.name), tracks,
    limited: tracks.length >= 100 || Number(list.totalTracks) > tracks.length}
}

const knownTracks=new Map()
export function rememberTracks(tracks) {
  for(const {id,title,artist,seconds,cover} of tracks){
    if(id && title && artist && seconds>0 && !knownTracks.has(id)) knownTracks.set(id,{title,artist,seconds,...(cover && {cover})})
  }
}

export async function resolveTrack(track,signal) {
  if (!track.id || (track.title && track.artist)) return
  if (knownTracks.has(track.id)) {
    Object.assign(track,knownTracks.get(track.id))
    return
  }
  fs.mkdirSync('.work/metadata', {recursive:true})
  const file = '.work/metadata/' + track.id + '.json'
  if (!fs.existsSync(file)) {
    const info = toTrack(await embed('track', track.id, signal))
    if (!info.artist || !info.title) throw new Temporary('Spotify has no details for this track. It may have been removed.')
    fs.writeFileSync(file, JSON.stringify(info))
  }
  Object.assign(track, JSON.parse(read(file)), {id:track.id})
  rememberTracks([track])
}

const normalize = text => clean(text).toLowerCase().normalize('NFKD')
  .replace(/\p{M}/gu, '').replace(/[’']/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  .replace(/\b(?:sped|speed)\s*up\b/g,'sped up').replace(/\b(super|ultra)slowed\b/g,'$1 slowed')
// Finds "ndls404" in "ndls 404" and "cheb" in "c h e b", on word boundaries.
const spaced = (wanted, got) => wanted.length >= 4 && wanted.length <= 60 &&
  new RegExp('(?:^| )' + [...wanted.replaceAll(' ','')].join(' ?') + '(?: |$)','u').test(got)
const coverage = (wanted, got) => {
  if (!wanted) return 0
  if (spaced(wanted,got)) return 1
  const words = wanted.split(' ')
  const found = new Set(got.split(' '))
  if (words.length > 1 && got.replaceAll(' ','').includes(wanted.replaceAll(' ',''))) return 1
  return words.filter(w=>found.has(w)).length / words.length
}

export function parseDuration(value) {
  if (!value) return 0
  if (Number(value)>0) return Number(value)
  if (!/^(?:\d+:){1,2}\d\d$/.test(value)) return 0
  return value.split(':').reduce((s,n)=>s*60+Number(n),0)
}

// Keep only song rows with a play endpoint. Album and artist cards are not playable.
export function musicRows(response) {
  const rows=[]
  function visit(obj){
    if (!obj || typeof obj!=='object') return
    const row=obj.musicResponsiveListItemRenderer
    if (!row) { for (const child of Object.values(obj)) visit(child); return }
    const cols=(row.flexColumns || []).map(c=>c.musicResponsiveListItemFlexColumnRenderer?.text?.runs || [])
    const title=cols[0]?.map(r=>r.text).join('')
    const id=row.playlistItemData?.videoId || cols[0]?.[0]?.navigationEndpoint?.watchEndpoint?.videoId ||
      row.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint?.watchEndpoint?.videoId
    if (!id || !title) return
    const details=cols.slice(1).flat()
    const artists=details.filter(r=>r.navigationEndpoint?.browseEndpoint?.browseId?.startsWith('UC'))
    const channel=artists.map(r=>r.text).join(', ') || details.map(r=>r.text).join('').split(' • ')[0]
    const release=details.find(r=>r.navigationEndpoint?.browseEndpoint?.browseId?.startsWith('MPRE'))?.text
    const times=details.concat((row.fixedColumns || []).flatMap(c=>c.musicResponsiveListItemFixedColumnRenderer?.text?.runs || []))
    const duration=parseDuration(times.findLast(r=>/^\d+:\d\d(:\d\d)?$/.test(r.text))?.text)
    rows.push({id,title,channel,duration,release,music:true})
  }
  visit(response.contents)
  return rows
}

// Soundtrack credits such as (From "Agneepath") are missing from most uploads.
const plainTitle = s => normalize(s.split(/\s*[(\[]?(?:feat\.|ft\.)\s/i)[0]
  .replace(/\s*(?:[(\[]\s*from\s+["“][^"”]*["”]\s*[)\]]|-\s*from\s+["“][^"”]*["”])/gi,''))

export function rankMatches(track, results) {
  const title = plainTitle(track.title)
  const artists = track.artist.split(/,\s*|;|\s+&\s+/).map(normalize).filter(Boolean)
  const versions = /\b(cover|karaoke|instrumental|live|remix|sped up|(?:super |ultra |bass )?slowed|nightcore|reverb|acoustic|clean|edit|mashup|tribute|reaction|extended|loop|demo|8d)\b/g
  const expected = new Set(title.match(versions))
  const ranked=[]
  for (const r of results) {
    if ((!r.url && !/^[\w-]{11}$/.test(r.id)) || !r.title || r.is_live || ['is_live','is_upcoming'].includes(r.live_status)) continue
    const channel=normalize(r.channel || r.uploader)
    const name=normalize(r.title)
    const bare=plainTitle(r.title)
    const duration=parseDuration(r.duration || r.duration_string)
    const delta=track.seconds && duration ? Math.abs(track.seconds-duration) : null
    const close=delta!==null && delta<=3
    const extra=new Set(name.match(versions))
    const versionOK=[...extra].every(v=>expected.has(v)) && [...expected].every(v=>extra.has(v))
    const t=coverage(title,name)
    const a=Math.max(0,...artists.map(artist=>coverage(artist,channel+' '+name)))
    const official=r.music || / topic$/.test(channel)
    const exact=name===title || bare===title
    const lengthOK=delta===null ? (duration ? duration<=900 : !!track.seconds)
      : delta<=Math.max(7,Math.min(15,track.seconds*.04))
    const named=t>=.8 && a>=.8
    // YouTube files some distributor uploads under a nameless "Release" channel.
    const fallback=exact && close && official && title.length>=6 && (!channel || channel==='release topic')
    // SoundCloud offers a 30 second sample of songs that need a subscription.
    const preview=r.provider==='SoundCloud' && duration>0 && duration<=31 && track.seconds>40
    const accepted=versionOK && lengthOK && (named || fallback) &&
      (duration>0 || (exact && a===1 && !!track.seconds))
    const score=t*6+a*4+(exact?2:0)+(official?2:0)+(close?2:0)+(versionOK?2:0)-Math.min(5,(delta??6)/5)
    ranked.push({...r,duration,score,accepted,preview,reason:preview?'preview only':!versionOK?'different version':!lengthOK?'different length':
      !named?'artist or title differs':!duration?'missing length':''})
  }
  return ranked.sort((a,b)=>b.score-a.score)
}
export const match=(track,results)=>rankMatches(track,results).find(r=>r.accepted)
