import type { PhoneFormValue } from '@lane/protocol'
import QuestionPrompt from '../components/QuestionPrompt'
import { createFileRoute } from '@tanstack/react-router'
import React, { useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  answerPhoneForm,
  cancelPhoneForm,
  ensurePhoneSession,
  getPhoneState,
  sendPhoneMessage,
  subscribePhone,
} from '../lib/phoneSession'
import {
  Badge,
  Button,
  Card,
  Container,
  Flex,
  Heading,
  ScrollArea,
  Separator,
  Text,
  TextArea,
} from '@radix-ui/themes'

export const Route = createFileRoute('/phone')({ component: Phone })

function Phone() {
  const [code, setCode] = useState('')
  const [text, setText] = useState('')
  const [status, setStatus] = useState('')
  const [lanOrigins, setLanOrigins] = useState<string[]>([])
  const [lanToken, setLanToken] = useState('')
  const [view, setView] = useState(() => getPhoneState())
  const endRef = useRef<HTMLDivElement | null>(null)
  const { messages, form, connected, working, transport } = view

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    setCode(params.get('code')?.trim() ?? '')
    setLanToken(params.get('token') ?? '')
    setLanOrigins(
      (params.get('lan') ?? '')
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
    )
  }, [])

  // 连接由模块级 session 持有：在手机页和监控页之间切换不会重新握手。
  useEffect(() => {
    if (!code) return
    ensurePhoneSession(code, lanOrigins, lanToken)
    setView(getPhoneState())
    return subscribePhone(() => setView(getPhoneState()))
  }, [code, lanOrigins, lanToken])

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' })
  }, [messages, working])

  function send(e: React.FormEvent) {
    e.preventDefault()
    const msg = text.trim()
    if (!msg || !code || working) return
    if (!sendPhoneMessage(msg, code)) {
      setStatus('连接未就绪，请稍候')
      return
    }
    setText('')
    setStatus('已发送，等待 agent 处理')
  }

  function replyForm(answer: Record<string, PhoneFormValue>) {
    if (!form) return
    answerPhoneForm(code, form.id, answer)
  }

  function cancelForm() {
    if (!form) return
    cancelPhoneForm(code, form.id)
  }

  const isError = status.includes('失败')

  return (
    <main className="phone-page">
      <Container size="2" px="4" py="3">
        <Flex align="center" justify="between" gap="3" wrap="wrap" mb="2">
          <Heading size="6">手机对话</Heading>
          <Badge size="2" color={connected ? 'green' : 'gray'} variant="soft">
            {connected
              ? `已连接 · ${transport === 'lan' ? '局域网' : '中继'}`
              : code
                ? '连接中…'
                : '缺少连接码'}
          </Badge>
        </Flex>
        <Text size="2" color="gray" as="p" mb="3">
          {code ? `连接码：${code}` : '请从 agent 端点击「手机连接」后扫码进入'}
        </Text>

        <Card size="2">
          <ScrollArea className="phone-scroll">
            <Flex direction="column" gap="2" pr="3">
              {messages.length === 0 ? (
                <Flex align="center" justify="center" py="8">
                  <Text size="2" color="gray">
                    等待 agent 输出…
                  </Text>
                </Flex>
              ) : (
                messages.map((message, index) => (
                  <div key={`${index}-${message.role}`} className={`phone-row ${message.role}`}>
                    <div className="phone-bubble">
                      {message.role === 'assistant' ? (
                        <div className="phone-markdown">
                          <ReactMarkdown
                            remarkPlugins={[remarkGfm]}
                            components={{
                              a: ({ node: _node, ...props }) => (
                                <a {...props} target="_blank" rel="noreferrer" />
                              ),
                            }}
                          >
                            {message.text}
                          </ReactMarkdown>
                        </div>
                      ) : (
                        <Text size="2" as="div">
                          {message.text}
                        </Text>
                      )}
                    </div>
                  </div>
                ))
              )}
              {working && (
                <div className="phone-working">
                  <span className="dot" />
                  <span className="dot" />
                  <span className="dot" />
                  <Text size="1" color="gray">
                    Agent 正在工作…
                  </Text>
                </div>
              )}
              <div ref={endRef} />
            </Flex>
          </ScrollArea>

          <Separator size="4" my="3" />

          {form ? (
            <QuestionPrompt form={form} onReply={replyForm} onCancel={cancelForm} />
          ) : (
            <form onSubmit={send}>
              <Flex direction="column" gap="2">
                <Flex align="end" gap="2">
                  <TextArea
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    autoComplete="off"
                    placeholder={code ? '给 agent 发消息' : '缺少连接码'}
                    rows={2}
                    resize="vertical"
                    disabled={!code}
                    style={{ flex: 1, minWidth: 0 }}
                  />
                  <Button
                    type="submit"
                    disabled={!text.trim() || !code || working}
                    style={{ flexShrink: 0 }}
                  >
                    发送
                  </Button>
                </Flex>
                {status && (
                  <Text size="1" color={isError ? 'red' : 'gray'}>
                    {status}
                  </Text>
                )}
              </Flex>
            </form>
          )}
        </Card>
      </Container>
    </main>
  )
}
