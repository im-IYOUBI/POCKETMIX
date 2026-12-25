import fs from 'node:fs'
import path from 'node:path'

const nameKey = t => t.title && t.artist ? (t.artist+'|'+t.title).toLowerCase() : ''

export function readQueue(file) {
  const data=JSON.parse(fs.readFileSync(file,'utf8'))
  // Earlier versions stored only the list of tracks.
  const queue=Array.isArray(data) ? {tracks:data} : data
  if(!Array.isArray(queue.tracks) || !queue.tracks.length) throw Error('Empty queue')
  return {...queue,name:queue.name || queue.tracks[0].album || 'Offline mix',removed:queue.removed || []}
}

// Hands out each saved entry once, so repeated songs keep separate entries.
function pool(tracks) {
  const left=new Set(tracks), ids=new Map(), names=new Map()
  const add=(map,k,t)=>{if(k)map.get(k)?.push(t) ?? map.set(k,[t])}
  for(const t of tracks){add(ids,t.id,t);add(names,nameKey(t),t)}
  return {
    take(t){
      const found=ids.get(t.id)?.find(o=>left.has(o)) ||
        names.get(nameKey(t))?.find(o=>left.has(o) && !(o.id && t.id))
      left.delete(found)
      return found
    },
    left
  }
}

// A changed playlist should continue in its existing folder. A short link
// import (Spotify shows 100 songs) can also be the start of a longer one.
export function findQueue(tracks,{link,limited},queues) {
  const options=[]
  for(const q of queues){
    const same=!!link && q.link===link
    if(link && q.link && !same) continue
    const p=pool(q.tracks)
    const shared=tracks.filter(t=>p.take(t)).length
    if(same || shared>=Math.max(tracks.length,q.tracks.length)/2 || (limited && shared>=tracks.length*.8))
      options.push({q,same,shared,saved:q.tracks.filter(t=>t.file).length})
  }
  options.sort((a,b)=>b.same-a.same || b.shared-a.shared || b.saved-a.saved)
  return options[0]?.q
}

export function mergeQueue(tracks,old,limited) {
  const p=pool([...old.tracks,...(old.removed || [])])
  const merged=tracks.map(t=>({...t,...p.take(t)}))
  if(limited && old.tracks.length>=tracks.length){
    // Only part of the playlist is visible, so nothing can be called removed.
    const kept=new Set(old.tracks)
    const fresh=merged.filter(t=>![...old.tracks].some(o=>(o.id && o.id===t.id) || (nameKey(o) && nameKey(o)===nameKey(t))))
    return {tracks:[...kept,...fresh].map(t=>({...t})),added:fresh.length,removed:(old.removed || []).filter(t=>p.left.has(t))}
  }
  const removed=[...p.left].filter(t=>t.file)
  return {tracks:merged,added:merged.filter(t=>!t.file).length,removed}
}

// Skips recorded by earlier versions include songs that were never properly
// searched. Their notes always mention Bandcamp, which is no longer searched.
export const deservesRetry = t => t.status==='Review' && !t.manual &&
  /Bandcamp|Missing Spotify metadata|HTTP 5\d\d|No close match/.test(t.error || '')

// Reuse audio that another mix already has.
export function copySaved(track,dir,queues) {
  if(!track.id) return
  for(const q of queues){
    const old=[...q.tracks,...q.removed].find(t=>t.id===track.id && t.file)
    if(!old || q.dir===dir) continue
    const from=path.join(q.dir,old.file)
    if(!fs.existsSync(from)) continue
    const file=String(track.number).padStart(4,'0')+old.file.replace(/^\d+/,'')
    fs.copyFileSync(from,path.join(dir,file))
    for(const k of ['source','video','provider','release']) if(old[k]) track[k]=old[k]
    return file
  }
}
