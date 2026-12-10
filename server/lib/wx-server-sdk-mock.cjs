// cloud.openid / cloud.getWXContext() 由服务端注入（不是 SDK 自动注入）
'ues strict';

const { Database } = require('./db-adapter.cjs')

const _db = new Database()

const cloud = {
  DYNAMIC_CURRENT_ENV: '',
  init() {},
  openid: '',
  database() {
    return _db
  },
  callFunction() {
    return Promise.resolve({ result: null })
  },
  getWXContext() {
    return { OPENID: this.openid, APPID: '', UNIONID: '' }
  },
  CLOUD_ENV: '',
  uploadFile() { return Promise.resolve({ fileID: '' }) },
  downloadFile() { return Promise.resolve({ fileContent: Buffer.alloc(0) }) },
}

module.exports = cloud;
module.exports.default = cloud;
