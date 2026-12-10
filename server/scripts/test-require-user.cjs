'use strict'
process.env.ENV = 'test'
const cloud = require('../node_modules/wx-server-sdk')
const db = cloud.database()

async function test() {
  const col = db.collection('users')  // 会自动变成 test_users
  console.log('table:', col._table)
  
  // 模拟 requireUser 的两步查询
  const openid = 'dev_openid_guoguo'
  
  console.log('\n=== Step 1: doc(openid).get() ===')
  const r1 = await col.doc(openid).get()
  console.log('result:', JSON.stringify(r1))
  
  console.log('\n=== Step 2: where({openid}).limit(1).get() ===')
  const r2 = await col.where({ openid }).limit(1).get()
  console.log('result:', JSON.stringify(r2))
  
  console.log('\n=== Step 2b: 显式传字符串 ===')
  const r3 = await col.where({ openid: 'dev_openid_guoguo' }).limit(1).get()
  console.log('result:', JSON.stringify(r3))
}
test().catch(e => console.error('FAIL:', e.message))
