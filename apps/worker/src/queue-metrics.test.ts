import { describe, expect, it } from 'vitest';
import { instanceIdFromArn, mapMetricResults } from './queue-metrics';

describe('instanceIdFromArn', () => {
  it('extracts the id', () => {
    expect(instanceIdFromArn('arn:aws:connect:ap-southeast-1:123456789012:instance/abcd-1234')).toBe('abcd-1234');
    expect(instanceIdFromArn('abcd-1234')).toBe('abcd-1234');
  });
});

describe('mapMetricResults', () => {
  const queues = [
    { id: 'q1', name: 'Retail Support' },
    { id: 'q2', name: 'Card Services' },
  ];

  it('maps values per queue and fills absent queues with zeros', () => {
    const rows = mapMetricResults(queues, [
      {
        Dimensions: { Queue: { Id: 'q1', Arn: 'arn' } },
        Collections: [
          { Metric: { Name: 'AGENTS_ONLINE', Unit: 'COUNT' }, Value: 5 },
          { Metric: { Name: 'AGENTS_AVAILABLE', Unit: 'COUNT' }, Value: 2 },
          { Metric: { Name: 'AGENTS_ON_CONTACT', Unit: 'COUNT' }, Value: 3 },
          { Metric: { Name: 'CONTACTS_IN_QUEUE', Unit: 'COUNT' }, Value: 4 },
          { Metric: { Name: 'OLDEST_CONTACT_AGE', Unit: 'SECONDS' }, Value: 95.6 },
        ],
      },
      { Dimensions: { Queue: { Id: 'unknown' } }, Collections: [] },
    ]);
    expect(rows).toEqual([
      {
        queueId: 'q1',
        queueName: 'Retail Support',
        agentsOnline: 5,
        agentsAvailable: 2,
        agentsOnContact: 3,
        agentsAfterContactWork: 0,
        contactsInQueue: 4,
        oldestContactAgeSec: 96,
      },
      {
        queueId: 'q2',
        queueName: 'Card Services',
        agentsOnline: 0,
        agentsAvailable: 0,
        agentsOnContact: 0,
        agentsAfterContactWork: 0,
        contactsInQueue: 0,
        oldestContactAgeSec: null,
      },
    ]);
  });
});
