import React, { useState } from 'react'
import { Card } from '../../components/ui/card'
import { ExternalLink, Gift, X } from 'lucide-react'

/**
 * 硅基流动推广位：注册并实名认证可领 16 元奖励，
 * 本插件的 AI 语义评分 / 话术生成走 OpenAI 兼容接口，
 * 用额度抵扣即可零成本使用，不必另行购买各家会员或充值。
 */
const PROMO_URL = 'https://cloud.siliconflow.cn/i/62b1xJEA'
// 本地打包资源：拓展离线 / GitHub 访问不稳定时二维码依然能显示
const QR_SRC = typeof chrome !== 'undefined' && chrome.runtime?.getURL
  ? chrome.runtime.getURL('share_sf-siliconflow.png')
  : 'share_sf-siliconflow.png'

export function SiliconFlowPromoCard() {
  const [zoom, setZoom] = useState(false)
  const [dismissed, setDismissed] = useState(false)

  if (dismissed) return null

  return (
    <>
      <Card className="relative overflow-hidden">
        <button
          onClick={() => setDismissed(true)}
          title="不再显示"
          className="absolute top-3 right-3 p-1 rounded-lg text-text-muted hover:text-text-primary hover:bg-surface-dark transition-colors"
        >
          <X className="w-4 h-4" />
        </button>

        <div className="flex items-center gap-2 mb-3">
          <Gift className="w-5 h-5 text-accent" />
          <span className="font-medium text-text-primary">零成本用 AI · 硅基流动</span>
        </div>

        <div className="flex items-start gap-4">
          <button
            onClick={() => setZoom(true)}
            title="点击放大二维码"
            className="shrink-0 w-24 h-24 rounded-lg bg-white p-1.5 border border-surface-hairline hover:border-accent transition-colors"
          >
            <img src={QR_SRC} alt="硅基流动注册二维码" className="w-full h-full object-contain" />
          </button>

          <div className="min-w-0 flex-1">
            <p className="text-sm text-text-secondary leading-relaxed">
              <span className="text-text-primary font-medium">注册并实名认证，领取 16 元奖励</span>
            </p>
            <p className="text-xs text-text-muted mt-1.5 leading-relaxed">
              奖励额度可直接用于本插件的 AI 语义评分、JD 理解与个性化打招呼话术。用额度抵扣，不必花钱买各大平台会员或充值，也能享受完整的 AI 能力。
            </p>
            <a
              href={PROMO_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 mt-2.5 text-xs text-accent hover:underline"
            >
              立即注册 <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>
        </div>

        <p className="text-xs text-text-muted mt-3 border-t border-surface-hairline pt-2.5">
          已有 API Key？到上方「AI 模型配置」选择「硅基流动」预设，填入密钥即可。
        </p>
      </Card>

      {zoom && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-surface-darkest/80 p-6"
          onClick={() => setZoom(false)}
        >
          <div className="bg-surface-dark rounded-2xl p-5 flex flex-col items-center gap-3 border border-surface-hairline" onClick={(e) => e.stopPropagation()}>
            <div className="bg-white rounded-lg p-2">
              <img src={QR_SRC} alt="硅基流动注册二维码" className="w-64 h-64 object-contain" />
            </div>
            <p className="text-sm text-text-primary">扫码注册并认证，领取 16 元</p>
            <a
              href={PROMO_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="text-xs text-accent hover:underline"
            >
              或点此打开链接
            </a>
            <button onClick={() => setZoom(false)} className="mt-1 text-xs text-text-muted hover:text-text-primary">
              关闭
            </button>
          </div>
        </div>
      )}
    </>
  )
}
