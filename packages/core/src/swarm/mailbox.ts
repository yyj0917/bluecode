import type { SwarmMessage } from './types.js';

export type MailboxListener = (message: SwarmMessage) => void;
export type Unsubscribe = () => void;

export class Mailbox {
  private readonly queues = new Map<string, SwarmMessage[]>();
  private readonly listeners = new Map<string, Set<MailboxListener>>();

  send(message: SwarmMessage): void {
    const target = message.to;

    if (target === '*') {
      for (const [agentId, queue] of this.queues) {
        if (agentId !== message.from) {
          queue.push(message);
          this.notifyListeners(agentId, message);
        }
      }
      return;
    }

    const queue = this.queues.get(target) ?? [];
    queue.push(message);
    this.queues.set(target, queue);
    this.notifyListeners(target, message);
  }

  receive(agentId: string): SwarmMessage[] {
    const messages = this.queues.get(agentId) ?? [];
    this.queues.delete(agentId);
    return messages;
  }

  peek(agentId: string): readonly SwarmMessage[] {
    return this.queues.get(agentId) ?? [];
  }

  /** 에이전트의 수신 큐를 초기화 (최초 등록 시 호출) */
  register(agentId: string): void {
    if (!this.queues.has(agentId)) {
      this.queues.set(agentId, []);
    }
  }

  clear(): void {
    this.queues.clear();
  }

  /**
   * 특정 에이전트로 수신되는 메시지를 push 방식으로 구독한다.
   * listener는 동기 호출되며, 예외는 catch 후 로깅 — 에러 격리 패턴.
   * @returns Unsubscribe 함수 — 호출하면 구독 해제
   */
  subscribe(agentId: string, listener: MailboxListener): Unsubscribe {
    let set = this.listeners.get(agentId);
    if (set === undefined) {
      set = new Set();
      this.listeners.set(agentId, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
    };
  }

  private notifyListeners(agentId: string, message: SwarmMessage): void {
    const set = this.listeners.get(agentId);
    if (set === undefined) return;
    for (const listener of set) {
      try {
        listener(message);
      } catch (err) {
        // 03-swarm.md §7.3 에러 격리: 한 리스너 실패가 다른 리스너에 전파되지 않음
        console.error(`Mailbox listener error for ${agentId}:`, err);
      }
    }
  }
}
