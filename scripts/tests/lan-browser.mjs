import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { networkInterfaces } from 'node:os'
import { createInterface } from 'node:readline'
import { startLan } from '../../gateway/src/lan.js'

// Run with JDK 21 and a private IPv4 interface. Only the test machine may
// connect. No public relay or external model provider participates.
export async function installLan({ gateway, identity, token, fixture, send, socket, cleanup }) {
  const local = Object.values(networkInterfaces()).flat().find(i => !i.internal && i.family === 'IPv4' &&
    /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(i.address) && Number(i.cidr.split('/')[1]) <= 30)
  if (!local) throw Error('A private network interface is required for the UDP broadcast test')
  execFileSync('javac', ['--release','8','-encoding','UTF-8','-d',fixture,
    'android/src/local/deepseek/chat/LanTransport.java','scripts/tests/LanPhone.java'], { windowsHide:true })
  const server = startLan({ gateway, identity, token, discoveryPort:0,
    addressFor: address => address === local.address ? address : undefined })
  await once(server.udp,'listening')
  const children = new Map()
  cleanup.push(() => { server.close(); for (const p of children.values()) p.kill() })
  socket.addEventListener('message', ({data}) => {
    const {method,params} = JSON.parse(data)
    if (method !== 'Runtime.bindingCalled' || params.name !== 'nativeLan') return
    const [id, kind, value] = JSON.parse(params.payload)
    if (kind === 'close') { children.get(id)?.stdin.end(); return }
    if (kind !== 'open') { children.get(id)?.stdin.write(kind+' '+value+'\n'); return }
    const child = spawn('java',['-cp',fixture,'LanPhone',local.address,local.cidr.split('/')[1],
      String(server.udp.address().port)], {windowsHide:true,stdio:['pipe','pipe','inherit']})
    children.set(id,child)
    child.stdin.on('error', () => {})
    child.stdin.write(value+'\n')
    child.once('exit', () => children.delete(id))
    createInterface({input:child.stdout}).on('line', line => {
      const detail = JSON.stringify([id,...line.split(' ')])
      void send('Runtime.evaluate',{expression:`window.dispatchEvent(new CustomEvent("singula-lan",{detail:${detail}}))`}).catch(()=>{})
    })
  })
  await send('Runtime.enable')
  await send('Runtime.addBinding',{name:'nativeLan'})
  await send('Page.addScriptToEvaluateOnNewDocument',{source:`
    window.AndroidGatewayLan={
      discover(id, token){ nativeLan(JSON.stringify([id,"open",token])) },
      write(id,binary,data){ nativeLan(JSON.stringify([id,binary?"binary":"text",data])); return true },
      buffered(){return 0},
      close(id){nativeLan(JSON.stringify([id,"close"]))}
    }`})
}
