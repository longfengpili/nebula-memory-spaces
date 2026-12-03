import assert from 'node:assert/strict'
import {test} from 'node:test'
import {resolveMemoryRoute} from '../lib/memory-http-routes.mjs'

test('内置模型设置和巡检使用已登记的 HTTP 资源',()=>{
  for(const [method,path,operation] of [
    ['GET','/api/settings/inspections/model','inspection-model-settings'],
    ['PATCH','/api/settings/inspections/model','inspection-model-settings'],
    ['POST','/api/inspections/model/probes','inspection-model-probe'],
    ['GET','/api/inspections/model/runs','inspection-model-runs'],
    ['POST','/api/inspections/model/runs','create-inspection-model-run']
  ]) assert.equal(resolveMemoryRoute(path,method)?.operation,operation)
})
