import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath } from 'node:url'
import { sourceLoc } from '../scripts/lib/source-loc.mjs'
import { settingsIndex } from '../scripts/lib/settings-index.mjs'

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url))

/**
 * @fontsource 的字体同时给了 woff2 和 woff，woff 只有很老的浏览器才用，却占了包里一半的体积（400 多个文件）。
 * 去掉 CSS 里的 woff 引用，构建时就不会再打进去
 */
const woff2Only = (): Plugin => ({
  name: 'woff2-only',
  apply: 'build',
  // CSS 里的 @import 在 Vite 内部展开，转换阶段看不到字体的 CSS，只能在出文件前改
  generateBundle(_, bundle) {
    for (const [name, f] of Object.entries(bundle)) {
      if (name.endsWith('.woff')) delete bundle[name]
      else if (f.type === 'asset' && name.endsWith('.css') && typeof f.source === 'string')
        f.source = f.source.replace(/,\s*url\([^)]*\.woff\)\s*format\(['"]?woff['"]?\)/g, '')
    }
  },
})

export default defineConfig(() => {
  return {
    // 配置文件在 config/ 下，root 用绝对路径指回仓库根的 web/，不受启动目录影响
    root: r('../web'),
    plugins: [woff2Only(), sourceLoc(r('../web/src')), settingsIndex(r('..')), react(), tailwindcss()],
    resolve: {
      alias: { '@': r('../web/src'), '@shared': r('../shared') },
    },
    server: {
      port: 5173,
      // /sandbox 是网页页签里本机 HTML 的沙箱源（server/web-view/sandbox.ts），和接口一样转给后端
      proxy: { '/api': 'http://localhost:8787', '/sandbox': 'http://localhost:8787' },
    },
    build: {
      outDir: '../dist',
      emptyOutDir: true,
      // 字体有 400 多个文件，和 js、css 堆在 assets/ 里很难翻；按类型分到子目录。
      // 文件名带哈希，按类型分不影响缓存；引用路径由 Vite 统一重写
      rollupOptions: {
        output: {
          entryFileNames: 'assets/js/[name]-[hash].js',
          chunkFileNames: 'assets/js/[name]-[hash].js',
          assetFileNames: (info) => {
            const name = info.names?.[0] ?? ''
            if (name.endsWith('.css')) return 'assets/css/[name]-[hash][extname]'
            if (/\.(woff2?|ttf|otf|eot)$/.test(name)) return 'assets/fonts/[name]-[hash][extname]'
            if (/\.(png|jpe?g|gif|svg|webp|avif|ico)$/.test(name)) return 'assets/img/[name]-[hash][extname]'
            return 'assets/[name]-[hash][extname]'
          },
        },
      },
    },
  }
})
