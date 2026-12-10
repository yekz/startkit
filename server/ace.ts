// 引导：dotenv 必须最先加载（AdonisJS v7 Ignitor 不自动加载 .env），然后 reflect-metadata 先于框架
import 'dotenv/config'
import 'reflect-metadata'
import { Ignitor } from '@adonisjs/core'

// appRoot 必须是 URL 对象或 file:// 字符串（Windows 反斜杠路径会让 new URL() 失败）
const appRoot = new URL('./', import.meta.url)

const ignitor = new Ignitor(appRoot)

await ignitor.ace().handle(process.argv.splice(2))
