import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { ProviderSettings } from '../components/ProviderSettings.jsx'

describe('ProviderSettings protected mode', () => {
  it('keeps deployment API keys read-only while leaving per-user OAuth available', () => {
    render(
      <ProviderSettings
        open
        providers={[{
          key: 'openai',
          label: 'OpenAI',
          defaultModel: 'gpt-4o',
          configured: false,
          oauthSupported: true
        }]}
        aiProvider="openai"
        setAiProvider={vi.fn()}
        settingsWritable={false}
        refreshProviders={vi.fn()}
        onClose={vi.fn()}
      />
    )

    expect(screen.getByText('API 키는 배포 환경에서 관리합니다.지원되는 OAuth 연결을 사용할 수 있습니다.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'API 키 · 배포 환경 관리' })).toBeDisabled()
    expect(screen.queryByPlaceholderText('OpenAI API 키를 입력하세요')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'OpenAI 계정으로 로그인' })).toBeEnabled()
  })
})
