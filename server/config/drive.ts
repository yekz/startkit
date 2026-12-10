import { defineConfig, services } from '@adonisjs/drive'

const uploadRoot = process.env.UPLOAD_DIR || './shared/uploads'

const driveConfig = defineConfig({
  default: 'uploads',

  services: {
    uploads: services.fs({
      location: uploadRoot,
      visibility: 'public',
    }),
  },
})

export default driveConfig

declare module '@adonisjs/drive/types' {
  export interface DriveDisks extends InferDriveDisks<typeof driveConfig> {}
}
