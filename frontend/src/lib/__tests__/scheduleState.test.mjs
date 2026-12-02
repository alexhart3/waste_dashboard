import test from 'node:test';
import assert from 'node:assert/strict';
import { resolvedSchedule } from '../scheduleState.ts';

test('saved days retain new model services and discard retired service keys', () => {
    const model = [{ key: 'existing', days: ['MON'] }, { key: 'new', days: ['WED'] }];
    const saved = [{ key: 'existing', days: [] }, { key: 'retired', days: ['SAT'] }];
    const result = resolvedSchedule(model, saved);
    assert.deepEqual(result, [{ key: 'existing', days: [] }, { key: 'new', days: ['WED'] }]);
    result[0].days.push('TUE');
    assert.deepEqual(saved[0].days, []);
});
