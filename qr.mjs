// A small QR encoder for short links: byte mode, level L, versions 1 to 5,
// which all use a single error correction block.
const DATA=[0,19,34,55,80,108], CHECK=[0,7,10,15,20,26]
const EXP=[], LOG=[]
for(let i=0,x=1;i<255;i++){EXP[i]=x;LOG[x]=i;x<<=1;if(x&256)x^=0x11d}
const mul=(a,b)=>a&&b?EXP[(LOG[a]+LOG[b])%255]:0

function remainder(data,size) {
  let gen=[1]
  for(let i=0;i<size;i++){
    const next=[...gen,0]
    gen.forEach((g,j)=>{next[j+1]^=mul(g,EXP[i])})
    gen=next
  }
  const r=[...data,...Array(size).fill(0)]
  for(let i=0;i<data.length;i++){
    const f=r[i]
    if(f)gen.forEach((g,j)=>{r[i+j]^=mul(g,f)})
  }
  return r.slice(data.length)
}

// Returns rows of '1' (dark) and '0' (light), without the quiet zone.
export function qr(text) {
  const bytes=[...Buffer.from(text)]
  const version=DATA.findIndex((n,i)=>i && n>=bytes.length+2)
  if(version<0) throw Error('Link is too long for a QR code')
  let bits='0100'+bytes.length.toString(2).padStart(8,'0')+bytes.map(b=>b.toString(2).padStart(8,'0')).join('')
  bits+='0'.repeat(Math.min(4,DATA[version]*8-bits.length))
  bits=bits.padEnd(Math.ceil(bits.length/8)*8,'0')
  const data=bits.match(/.{8}/g).map(b=>parseInt(b,2))
  for(let pad=0xec;data.length<DATA[version];pad^=0xec^0x11) data.push(pad)
  const stream=[...data,...remainder(data,CHECK[version])].map(b=>b.toString(2).padStart(8,'0')).join('')

  const size=17+4*version
  const grid=Array.from({length:size},()=>Array(size).fill(null))
  const set=(r,c,v)=>{if(r>=0&&c>=0&&r<size&&c<size)grid[r][c]=v?1:0}
  const finder=(r,c)=>{
    for(let i=-1;i<8;i++)for(let j=-1;j<8;j++){
      const d=Math.max(Math.abs(i-3),Math.abs(j-3))
      set(r+i,c+j,d!==2&&d<4)
    }
  }
  finder(0,0);finder(0,size-7);finder(size-7,0)
  if(version>1)for(let i=-2;i<3;i++)for(let j=-2;j<3;j++)set(size-7+i,size-7+j,Math.max(Math.abs(i),Math.abs(j))!==1)
  for(let i=8;i<size-8;i++){set(6,i,i%2===0);set(i,6,i%2===0)}
  // Level L (01) with mask 0, plus its BCH check bits.
  let rem=0b01000
  for(let i=0;i<10;i++) rem=(rem<<1)^((rem>>9)*0x537)
  const format=((0b01000<<10)|rem)^0x5412
  for(let i=0;i<15;i++){
    const v=format>>i&1
    set(i<6?i:i<8?i+1:size-15+i,8,v)
    set(8,i<8?size-1-i:i<9?7:14-i,v)
  }
  set(size-8,8,1)
  let n=0
  for(let right=size-1,up=true;right>0;right-=2,up=!up){
    if(right===6)right=5
    for(let k=0;k<size;k++){
      const r=up?size-1-k:k
      for(const c of [right,right-1]) if(grid[r][c]===null) grid[r][c]=Number(stream[n++]||0)^((r+c)%2===0?1:0)
    }
  }
  return grid.map(row=>row.join(''))
}
