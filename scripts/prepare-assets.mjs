import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const srcMathJax = path.join(root, 'node_modules', 'mathjax')
const destMathJax = path.join(root, 'src', 'renderer', 'public', 'mathjax')

fs.mkdirSync(path.join(destMathJax, 'input', 'tex', 'extensions'), { recursive: true })
fs.mkdirSync(path.join(destMathJax, 'ui'), { recursive: true })

fs.copyFileSync(path.join(srcMathJax, 'tex-svg.js'), path.join(destMathJax, 'tex-svg.js'))

const optionalFiles = [
  ['input/tex/extensions/physics.js', 'input/tex/extensions/physics.js'],
  ['input/tex/extensions/mhchem.js', 'input/tex/extensions/mhchem.js'],
  ['input/tex/extensions/cancel.js', 'input/tex/extensions/cancel.js'],
  ['input/tex/extensions/color.js', 'input/tex/extensions/color.js'],
  ['ui/safe.js', 'ui/safe.js'],
  ['sre/speech-worker.js', 'sre/speech-worker.js']
]
for (const [srcRel, dstRel] of optionalFiles) {
  const s = path.join(srcMathJax, srcRel)
  const d = path.join(destMathJax, dstRel)
  if (fs.existsSync(s)) {
    fs.mkdirSync(path.dirname(d), { recursive: true })
    fs.copyFileSync(s, d)
  }
}
console.log('Copied offline MathJax 4 assets to src/renderer/public/mathjax')
