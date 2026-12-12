import type React from 'react'
import type { MarkoraApi } from '@shared/types'

declare global {
  interface Window {
    markoraApi: MarkoraApi
    MathJax?: {
      tex2svg?: (tex: string, options?: { display?: boolean }) => HTMLElement
      tex2svgPromise?: (tex: string, options?: { display?: boolean }) => Promise<HTMLElement>
      texReset?: (start?: number) => void
      typesetClear?: (elements?: HTMLElement[]) => void
      startup?: {
        promise?: Promise<void>
      }
      config?: Record<string, unknown>
    }
  }

  namespace JSX {
    interface IntrinsicElements {
      content: React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement>
    }
  }
}

export {}
