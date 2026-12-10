import { Ignitor } from '@adonisjs/core'

const ignitor = new Ignitor(new URL('../', import.meta.url))

await ignitor.ace().handle(process.argv.splice(2))
