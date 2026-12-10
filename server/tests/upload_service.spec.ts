// tests/upload_service.spec.ts — P2-19 Drive 统一后附件存储封装验收
//
// 覆盖面：
//   1. saveUploadBuffer 落盘到 uploads disk /<subDir>/，返回相对路径（无绝对路径、无 .. 穿越）
//   2. 文件实际存在（fs 验证）+ readUpload 可读回内容
//   3. isSafeRelPath 拒绝穿越/绝对路径/盘符路径
//   4. 文件名由服务端生成（时间戳+随机），非客户端原始名
//   5. 子目录自动创建
//   6. uploadUrl 返回 /uploads/<rel> 相对路径
//   7. uploadDirReady disk 就绪检查
//
// 落盘扩展名一律取 image 族：saveUploadBuffer 入口即白名单闸（R-03），非白名单后缀直接抛错。
//
// 注意：@adonisjs/drive/services/main 是 AdonisJS service container 导出，
// 只有 app boot 后才能用。Japa 测试进程本身不 boot app（bootstrap.ts 只 spawn 独立 HTTP server），
// 故用 fs 直接验证 Drive 写入的磁盘文件内容。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  saveUploadBuffer,
  isSafeRelPath,
  readUpload,
  uploadUrl,
  uploadDirReady,
  uploadDir,
} from '../app/services/upload.js'

test.group('附件存储封装（Drive 统一后）', () => {
  test('saveUploadBuffer 返回相对路径且文件实际落盘', async () => {
    const rel = await saveUploadBuffer(Buffer.from('hello'), 'avatars', '.png')
    assert.ok(rel.startsWith('avatars/'), `相对路径应以子目录开头，实际 ${rel}`)
    assert.ok(!rel.startsWith('/') && !rel.includes('..'), `不得含绝对路径/穿越，实际 ${rel}`)
    const abs = join(uploadDir(), rel)
    assert.ok(existsSync(abs), `文件应落盘 ${abs}`)
    assert.equal(readFileSync(abs, 'utf-8'), 'hello')
  })

  test('readUpload 可通过相对路径读取 Buffer', async () => {
    const rel = await saveUploadBuffer(Buffer.from('world'), 'photos', '.png')
    const buf = await readUpload(rel)
    assert.ok(buf, 'readUpload 应返回 Buffer')
    assert.equal(buf!.toString('utf-8'), 'world')
    // 不存在的 key 返回 null
    assert.equal(await readUpload('nonexistent/file.jpg'), null)
  })

  test('文件名由服务端生成：含时间戳+随机段，非客户端名', async () => {
    const rel = await saveUploadBuffer(Buffer.from('x'), 'photos', 'my-original-name.jpg')
    const name = rel.split('/').pop()!
    assert.match(name, /^\d+_[0-9a-f]{12}\.jpg$/, `服务端文件名格式，实际 ${name}`)
    assert.ok(!name.includes('my-original-name'), '不得保留客户端原始名')
  })

  test('uploadUrl 返回 /uploads/<rel> 相对路径', async () => {
    const rel = 'avatars/u_12.jpg'
    assert.equal(uploadUrl(rel), '/uploads/avatars/u_12.jpg')
    assert.equal(uploadUrl('../etc/passwd'), null, '非法路径应返回 null')
  })

  test('isSafeRelPath 拒绝穿越/绝对/盘符路径', async () => {
    assert.equal(isSafeRelPath('../etc/passwd'), false, '.. 穿越')
    assert.equal(isSafeRelPath('/etc/passwd'), false, '绝对路径')
    assert.equal(isSafeRelPath('C:/Windows/system32'), false, '盘符路径')
    assert.equal(isSafeRelPath('avatars/u_1.jpg'), true, '合法相对路径')
    assert.equal(isSafeRelPath(''), false, '空串')
    assert.equal(isSafeRelPath('avatars/../u.jpg'), false, '内嵌穿越')
  })

  test('子目录自动创建（深层 path）', async () => {
    const rel = await saveUploadBuffer(Buffer.from('deep'), 'a/b/c', '.png')
    const abs = join(uploadDir(), rel)
    assert.ok(existsSync(abs), `深层子目录应自动创建，文件应存在 ${abs}`)
  })

  test('uploadDirReady disk 就绪检查返回 boolean', async () => {
    const ready = await uploadDirReady()
    assert.equal(typeof ready, 'boolean')
  })
})
