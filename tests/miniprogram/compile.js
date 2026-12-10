// 预编译小程序 .ts -> .build（在跑 node --test 前执行一次）
const { compile } = require('./harness');
compile();
console.log('小程序已编译到 .build');
