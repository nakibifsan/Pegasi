import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'app.pegasi.stacker',
  appName: 'Pegasi',
  webDir: 'dist',
  android: {
    allowMixedContent: false,
  },
};

export default config;
