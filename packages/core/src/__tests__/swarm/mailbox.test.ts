import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Mailbox } from '@bluecode/core/swarm/mailbox';
import { SwarmMessage, MessageType } from '@bluecode/core/swarm/types';

describe('Mailbox', () => {
  let mailbox: Mailbox;

  beforeEach(() => {
    mailbox = new Mailbox();
    mailbox.register('agentA');
    mailbox.register('agentB');
    mailbox.register('agentC');
  });

  it('should send and receive messages for a specific agent', () => {
    const message: SwarmMessage = {
      id: 'msg1',
      from: 'agentX',
      to: 'agentA',
      type: 'task_request',
      payload: { taskId: '123' },
      timestamp: Date.now(),
    };

    mailbox.send(message);
    const receivedMessages = mailbox.receive('agentA');

    expect(receivedMessages).toHaveLength(1);
    expect(receivedMessages[0]).toEqual(message);
    expect(mailbox.receive('agentA')).toHaveLength(0); // Should be cleared after receive
  });

  it('should filter messages by target agent', () => {
    const msgA: SwarmMessage = {
      id: 'msgA',
      from: 'agentX',
      to: 'agentA',
      type: 'task_request',
      payload: {},
      timestamp: Date.now(),
    };
    const msgB: SwarmMessage = {
      id: 'msgB',
      from: 'agentY',
      to: 'agentB',
      type: 'task_request',
      payload: {},
      timestamp: Date.now(),
    };

    mailbox.send(msgA);
    mailbox.send(msgB);

    const receivedA = mailbox.receive('agentA');
    expect(receivedA).toHaveLength(1);
    expect(receivedA[0]).toEqual(msgA);

    const receivedB = mailbox.receive('agentB');
    expect(receivedB).toHaveLength(1);
    expect(receivedB[0]).toEqual(msgB);
  });

  it('should return an empty array when receiving from an empty queue', () => {
    expect(mailbox.receive('agentA')).toHaveLength(0);
    expect(mailbox.receive('nonExistentAgent')).toHaveLength(0);
  });

  it('should call subscribe callback for new messages', () => {
    const listener = vi.fn();
    mailbox.subscribe('agentA', listener);

    const message: SwarmMessage = {
      id: 'msg2',
      from: 'agentX',
      to: 'agentA',
      type: 'task_request',
      payload: {},
      timestamp: Date.now(),
    };
    mailbox.send(message);

    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(message);
  });

  it('should not call subscribe callback after unsubscribe', () => {
    const listener = vi.fn();
    const unsubscribe = mailbox.subscribe('agentA', listener);
    unsubscribe();

    const message: SwarmMessage = {
      id: 'msg3',
      from: 'agentX',
      to: 'agentA',
      type: 'task_request',
      payload: {},
      timestamp: Date.now(),
    };
    mailbox.send(message);

    expect(listener).not.toHaveBeenCalled();
  });

  it('should broadcast messages to all other registered agents when target is "*"', () => {
    const broadcastMessage: SwarmMessage = {
      id: 'broadcast1',
      from: 'agentA', // agentA sends a broadcast
      to: '*',
      type: 'context',
      payload: { data: 'global context' },
      timestamp: Date.now(),
    };

    mailbox.send(broadcastMessage);

    // agentA should not receive its own broadcast
    expect(mailbox.receive('agentA')).toHaveLength(0);

    // agentB and agentC should receive the broadcast
    const receivedB = mailbox.receive('agentB');
    expect(receivedB).toHaveLength(1);
    expect(receivedB[0]).toEqual(broadcastMessage);

    const receivedC = mailbox.receive('agentC');
    expect(receivedC).toHaveLength(1);
    expect(receivedC[0]).toEqual(broadcastMessage);
  });

  it('should not notify listeners of the sender for broadcast messages', () => {
    const listenerA = vi.fn();
    const listenerB = vi.fn();
    mailbox.subscribe('agentA', listenerA);
    mailbox.subscribe('agentB', listenerB);

    const broadcastMessage: SwarmMessage = {
      id: 'broadcast2',
      from: 'agentA',
      to: '*',
      type: 'context',
      payload: {},
      timestamp: Date.now(),
    };
    mailbox.send(broadcastMessage);

    expect(listenerA).not.toHaveBeenCalled(); // Sender's listener should not be called
    expect(listenerB).toHaveBeenCalledTimes(1);
    expect(listenerB).toHaveBeenCalledWith(broadcastMessage);
  });

  it('should handle listener errors gracefully without stopping other listeners', () => {
    const failingListener = vi.fn(() => { throw new Error('Listener failed'); });
    const workingListener = vi.fn();

    mailbox.subscribe('agentA', failingListener);
    mailbox.subscribe('agentA', workingListener);

    const message: SwarmMessage = {
      id: 'msgError',
      from: 'agentX',
      to: 'agentA',
      type: 'task_request',
      payload: {},
      timestamp: Date.now(),
    };

    // Mock console.error to prevent test output pollution
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    mailbox.send(message);

    expect(failingListener).toHaveBeenCalledTimes(1);
    expect(workingListener).toHaveBeenCalledTimes(1); // Other listener should still be called
    expect(consoleErrorSpy).toHaveBeenCalledTimes(1); // Error should be logged
    expect(consoleErrorSpy).toHaveBeenCalledWith(expect.stringContaining('Mailbox listener error'), expect.any(Error));

    consoleErrorSpy.mockRestore();
  });
});
