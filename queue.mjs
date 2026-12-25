import {setTimeout as sleep} from 'node:timers/promises'
import {errorLine} from './errors.mjs'

export const parallelism = value => [1,2,3,4].includes(value) ? value : 3
export const maxAttempts = 3
const minute = 60000

// Songs are picked by status, so a retry or a corrected link joins a running
// queue. Output order always comes from the original tracks array.
export async function processQueue({tracks,limit,signal,resolve,download,save,report,
  spacing=2000,retryDelay=3*minute,holdBase=5*minute,maxHolds=5,poll=250}) {
  const active=new Set()
  const notBefore=new Map()
  const recent=[]
  const most=parallelism(limit)
  let allowed=most, gap=spacing, nextStart=0
  let holdUntil=0, holds=0, held=0, reason='', streak=0
  let finished=0, saveError=''
  const started=Date.now()
  const waiting=t=>!t.file && t.status==='Queued'
  // Time spent on hold does not count towards the speed.
  const clock=()=>Date.now()-started-held

  function progress(){
    const left=tracks.filter(waiting).length+active.size
    const span=recent.length>=3 ? (recent.at(-1)-recent[0])/minute : 0
    report({active:[...active],finished,total:finished+left,saveError,
      rate:span>0 ? (recent.length-1)/span : 0,
      hold:holdUntil>Date.now() ? {until:holdUntil,reason} : null,slowed:allowed<most,delayed:left>0 && !active.size && !next()})
  }
  function checkpoint(){
    // Each checkpoint includes the full queue, so the next one can recover
    // from a locked file without interrupting the remaining downloads.
    try {save(); saveError=''} catch(e) {saveError=errorLine(e)}
  }
  function next(){
    const now=Date.now()
    let best
    for(const t of tracks){
      if(!waiting(t) || active.has(t.number) || notBefore.get(t)>now) continue
      if(!best || (t.attempts||0)<(best.attempts||0)) best=t
      if(!best.attempts) break
    }
    return best
  }
  function block(e){
    // Songs already in flight can hit the same block. Count it once.
    if(holdUntil>Date.now()) return
    holds++
    const wait=e.reason==='offline' ? Math.min(holdBase,holdBase/5*holds) : Math.min(60*minute,holdBase*2**(holds-1))
    reason=e.reason
    holdUntil=Date.now()+wait
    held+=wait
    streak=0
    recent.length=0
    if(e.reason!=='offline'){
      allowed=1
      gap=Math.min(Math.max(spacing,15000),gap*2)
    }
  }
  function succeeded(){
    holds=0
    if(++streak%15===0){
      allowed=Math.min(most,allowed+1)
      gap=Math.max(spacing,gap/2)
    }
  }
  const pause=ms=>sleep(ms,undefined,{signal}).catch(()=>{})

  async function worker(index){
    while(!signal.aborted){
      const hold=holdUntil-Date.now()
      if(hold>0){
        if(holds>maxHolds) return
        await pause(Math.min(hold,1000))
        continue
      }
      const any=tracks.some(waiting)
      if(!any && !active.size) return
      if(index>=allowed || !any){await pause(poll);continue}
      // Spread starts across time, without making completed jobs sleep.
      const wait=nextStart-Date.now()
      if(wait>0){await pause(Math.min(wait,1000));continue}
      const track=next()
      if(!track){await pause(poll);continue}
      nextStart=Date.now()+gap
      track.status='Looking up'
      track.error=''
      active.add(track.number)
      progress()
      try {
        await resolve(track,signal)
        signal.throwIfAborted()
        if(!track.artist || !track.title) throw Error('Missing artist or title.')
        track.file=await download(track,signal)
        if(!track.file) throw Error('No audio file returned.')
        track.status='Saved'
        delete track.attempts
        succeeded()
      } catch(e) {
        if(signal.aborted) track.status='Queued'
        else if(e?.blocked) {
          track.status='Queued'
          block(e)
        } else {
          const attempts=(track.attempts||0)+1
          track.error=errorLine(e)
          if(e?.temporary && attempts<maxAttempts){
            track.status='Queued'
            track.attempts=attempts
            notBefore.set(track,Date.now()+retryDelay)
          } else {
            track.status='Review'
            delete track.attempts
          }
        }
        if(track.status==='Queued' && !track.manual) delete track.provider
      }
      active.delete(track.number)
      if(track.status!=='Queued'){
        finished++
        recent.push(clock())
        if(recent.length>20) recent.shift()
      }
      checkpoint()
      progress()
    }
  }
  const ticker=setInterval(progress,1000)
  try {await Promise.all(Array.from({length:most},(_,i)=>worker(i)))}
  finally {clearInterval(ticker)}
  signal.throwIfAborted()
  if(holds>maxHolds) throw Error(reason==='offline'
    ? 'No internet connection. Your songs are still queued. Choose Resume queue when you are back online.'
    : 'The music service is still limiting this connection. Your songs are still queued. Try Resume queue in a few hours.')
}
