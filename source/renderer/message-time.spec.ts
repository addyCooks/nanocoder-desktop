import test from 'ava';
import {clockTime, dayLabel, dayName, timeStamp} from '@/renderer/message-time';

const local = (day: number, hour: number, minute: number) =>
	new Date(2026, 9, day, hour, minute).getTime();

test('live times show local clock time with a 12-hour clock and AM or PM (A2)', t => {
	t.is(clockTime(local(31, 10, 42)), '10:42 AM');
	t.is(clockTime(local(31, 4, 5)), '4:05 AM');
	t.is(clockTime(local(31, 0, 7)), '12:07 AM');
	t.is(clockTime(local(31, 12, 0)), '12:00 PM');
	t.is(clockTime(local(31, 17, 36)), '5:36 PM');
	t.is(timeStamp(local(31, 10, 42)), new Date(local(31, 10, 42)).toISOString());
});

test('day labels name today, yesterday and older days in lowercase (A2)', t => {
	const now = local(31, 12, 0);
	t.is(dayName(local(31, 0, 1), now), 'today');
	t.is(dayName(local(30, 23, 59), now), 'yesterday');
	t.is(dayName(local(29, 9, 0), now), '29 oct');
	t.is(dayLabel(local(31, 10, 42), now), 'today · 10:42 AM');
	t.is(dayLabel(local(30, 22, 15), now), 'yesterday · 10:15 PM');
});
