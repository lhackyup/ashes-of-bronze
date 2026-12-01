import { defineConfig } from 'vite';

export default defineConfig(({ mode }) => {
  const isItch = mode === 'itch';
  return {
    base: isItch ? './' : '/ashes-of-bronze/',
    root: '.',
    publicDir: 'public',
    server: {
      port: 3000,
      open: false
    },
    build: {
      outDir: isItch ? 'dist-itch' : 'dist',
      assetsDir: 'assets',
      sourcemap: !isItch
    }
  };
});
