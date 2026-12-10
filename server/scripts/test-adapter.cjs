'use strict'
// 直接测 adapter
process.env.ENV = 'test'
const cloud = require('../node_modules/wx-server-sdk')
const db = cloud.database()

async function test() {
  const usersCol = db.collection('users')
  console.log('collection table:', usersCol._table || '(checking internal)')
  
  // add
  const r1 = await usersCol.add({ data: {
    _id: 'u_test1',
    openid: 'wx_test_direct',
    nickname: 'DirectTest',
    status: 'active',
    created_at: new Date().toISOString(),
    last_login_at: new Date().toISOString(),
  }})
  console.log('add result:', JSON.stringify(r1))
  
  // get
  const r2 = await usersCol.where({ openid: 'wx_test_direct' }).limit(1).get()
  console.log('get:', JSON.stringify(r2))
  
  // doc().get()
  const r3 = await usersCol.doc('u_test1').get()
  console.log('doc.get:', JSON.stringify(r3))
  
  // count
  const r4 = await usersCol.where({ status: 'active' }).count()
  console.log('count:', JSON.stringify(r4))
  
  // update
  await usersCol.doc('u_test1').update({ data: { nickname: 'UpdatedDirect' } })
  const r5 = await usersCol.doc('u_test1').get()
  console.log('after update nickname:', r5.data?.nickname)
  
  console.log('\n✅ All adapter ops passed!')
}
test().catch(e => { console.error('❌ FAIL:', e); process.exit(1) })
