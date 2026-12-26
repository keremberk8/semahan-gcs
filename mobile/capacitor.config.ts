import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'tr.semahan.yks',
  appName: 'SEMAHAN YKS',
  webDir: '../frontend/out',
  server: {
    androidScheme: 'http',
    cleartext: true,
  },
  android: {
    backgroundColor: '#090c11',
  },
  ios: {
    backgroundColor: '#090c11',
  },
};

export default config;
