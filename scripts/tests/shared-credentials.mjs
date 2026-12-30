// Run with Node 24+. Only synthetic, offline credentials and a fake Web Storage area.
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

registerHooks({
  resolve(name, context, next) {
    if (context.parentURL?.includes('/src/services/') && name.startsWith('.') && name.endsWith('.js')) {
      return next(name.slice(0,-3) + '.ts', context)
    }
    return next(name, context)
  },
})
const storage = {}
globalThis.localStorage = Object.defineProperties(storage, {
  getItem: {value: key => storage[key] ?? null},
  setItem: {value: (key, value) => {
    if (failWrite && key.includes('shared-credentials')) { failWrite = false; throw Error('quota') }
    storage[key] = String(value)
  }},
  removeItem: {value: key => { delete storage[key] }},
})
let failWrite = false
const folders = await import('../../src/services/chat/folderStorage.ts')
const settings = await import('../../src/services/settings.ts')
const { chatRoute, imageRoute, sharedKey, savedAddresses, transferSetting } = await import('../../src/services/apiCredentials.ts')
const { setApiKey, setProviderProfile, setSelectedModel, setImageGeneration, readFolderSettings, useSettings } = settings
const activate = id => {
  folders.setActiveFolderId(id)
  settings.activateSettingsFolder(id)
  return useSettings.getState()
}
const chat = 'chat-demo:provider-profiles'
const deep = 'chat-demo:api-key'
const images = 'chat-demo:image-generation'
const base = 'https://example.invalid/v1'
const other = base + '/another'
for (const id of ['default','work','other']) {
  folders.writeFolderValue(id,deep,'deep-'+id)
  folders.writeFolderValue(id,chat,JSON.stringify({
    openai:{model:'model-'+id,apiKey:'openai-'+id},
    custom:{model:'relay-'+id,base:id === 'other' ? other : base,apiKey:'relay-key-'+id},
  }))
  folders.writeFolderValue(id,'chat-demo:selected-model',JSON.stringify({provider:'openai',model:'model-'+id}))
  folders.writeFolderValue(id,images,JSON.stringify({provider:'seedream',model:'image-'+id,apiKey:'image-key-'+id}))
}
let state = activate('work')
assert.equal(state.apiKey,'deep-work')
assert.equal(activate('default').apiKey,'deep-default')
assert.equal(activate('new').apiKey,'deep-work')
assert.equal(readFolderSettings('new').providerProfiles.openai.apiKey,'openai-work')
assert(!readFolderSettings('new').providerProfiles.openai.model)
assert.equal(readFolderSettings('new').imageGeneration,null)
assert.equal(sharedKey(imageRoute('seedream')),'image-key-work')
assert.equal(savedAddresses('custom').length,2)
assert.equal(sharedKey(chatRoute('custom',base+'/')),'relay-key-work')
assert.equal(sharedKey(chatRoute('custom',other)),'relay-key-other')
assert.equal(sharedKey(chatRoute('custom',base+'/third')),'')
assert.equal(sharedKey(chatRoute('openai',base)),'')
state = activate('default')
setProviderProfile('openai',{ ...state.providerProfiles.openai, reasoning:{effort:'high'} })
setSelectedModel({provider:'openai',model:'different'})
setProviderProfile('custom',{...state.providerProfiles.custom,model:'new-relay'})
setImageGeneration({...state.imageGeneration,model:'new-image'})
assert.equal(activate('work').providerProfiles.openai.apiKey,'openai-work')
assert.equal(activate('default').providerProfiles.custom.apiKey,'relay-key-default')
setProviderProfile('custom',{base:other,model:'other'})
assert.equal(sharedKey(chatRoute('custom',base)),'relay-key-default')
assert.equal(readFolderSettings('work').providerProfiles.custom.apiKey,'relay-key-work')
setProviderProfile('custom',{base,model:'new-relay'})
assert.equal(activate('default').providerProfiles.custom.apiKey,'relay-key-default')
assert.equal(activate('default').imageGeneration.apiKey,'image-key-default')
assert.equal(readFolderSettings('work').providerProfiles.openai.reasoning,undefined)
assert.equal(readFolderSettings('work').selectedModel.model,'model-work')
assert.equal(readFolderSettings('work').imageGeneration.apiKey,'image-key-work')
console.log('PASS old conflicts, blank-key model and effort edits, clean folder and URL separation')

const before = JSON.stringify(Object.entries(storage).sort())
failWrite = true
assert.throws(()=>setApiKey('new'),/quota/)
assert.equal(JSON.stringify(Object.entries(storage).sort()),before)
setApiKey('shared-deep')
setProviderProfile('custom',{base,model:'new-relay',apiKey:'shared-relay'},'shared-relay')
setProviderProfile('openai',{model:'different',apiKey:'shared-openai'},'shared-openai')
setImageGeneration({provider:'seedream',model:'new-image',apiKey:'shared-img'},'shared-img')
for (const id of ['default','work','other','new']) {
  const current = activate(id)
  assert.equal(current.apiKey,'shared-deep')
  assert.equal(current.providerProfiles.openai.apiKey,'shared-openai')
  assert.equal(transferSetting(id,deep),'shared-deep')
  assert.equal(JSON.parse(transferSetting(id,chat)).openai.apiKey,'shared-openai')
  if (id !== 'new') {
    assert.equal(current.imageGeneration.apiKey,'shared-img')
    assert.equal(current.providerProfiles.custom.apiKey,id === 'other' ? 'relay-key-other' : 'shared-relay')
  }
  assert(!String(folders.readFolderValue(id,chat)).includes('shared-openai'))
  assert(!String(folders.readFolderValue(id,images)).includes('shared-img'))
}
assert.equal(readFolderSettings('work').selectedModel.model,'model-work')
assert.equal(readFolderSettings('default').selectedModel.model,'different')
assert.equal(readFolderSettings('work').imageGeneration.model,'image-work')
assert.equal(sharedKey(imageRoute('qwen','one','cn-beijing')),'')
assert.notEqual(imageRoute('qwen','one','cn-beijing'),imageRoute('qwen','one','ap-southeast-1'))
folders.deleteFolderStorage('work')
assert.equal(activate('default').apiKey,'shared-deep')
assert.equal(sharedKey(chatRoute('custom',base)),'shared-relay')
setApiKey(null)
assert.equal(activate('other').apiKey,null)
console.log('PASS explicit rotation, storage rollback, QR materialization, key removal, independent models and folder deletion')
