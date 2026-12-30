<script lang="ts">
	import { onMount } from 'svelte';
	import { Usb, Unplug, Crosshair } from '@lucide/svelte';
	import { EncoderSerial, turnDegrees } from '$lib/services/encoderSerial.js';
	import { EncoderSender } from '$lib/services/encoderSender.js';
	import { sendArmEncoderJoints } from '$lib/services/roverApi.js';
	import { apiStatus } from '$lib/stores/apiStore';
	import ToggleSwitch from '$lib/components/ui/ToggleSwitch.svelte';
	import * as Card from '$lib/components/ui/card';
	import { Button } from '$lib/components/ui/button';
	import { Badge } from '$lib/components/ui/badge';

	const REFRESH_MS = 100;
	const SEND_MS = 50;
	// Turns smaller than this are treated as sensor noise, not a moved joint.
	const MOVED_DEGREES = 5;

	let encoder: EncoderSerial | null = null;
	const sender = new EncoderSender({ send: sendArmEncoderJoints });
	let sending = $state(false);
	let sent = $state(0);
	let sendError = $state('');
	let supported = $state(true);
	let view = $state.raw<any>(null);
	// Raw counts saved by "Mark position", to see which joint moves.
	let marked = $state.raw<(number | null)[] | null>(null);

	let status = $derived(view?.status ?? 'disconnected');
	let label = $derived(status === 'connected' ? (view.live ? 'Live' : 'No data') : status === 'connecting' ? 'Connecting' : 'Disconnected');
	let rows = $derived((view?.frame?.channels ?? []).map((channel: any, index: number) => {
		const change = marked ? turnDegrees(marked[index], channel.raw) : null;
		return { index, channel, change, moved: change !== null && Math.abs(change) >= MOVED_DEGREES };
	}));

	$effect(() => sender.setEnabled(sending && $apiStatus === 'connected'));

	function refresh() {
		if (encoder) view = encoder.snapshot();
		sent = sender.sent; sendError = sender.error;
	}

	onMount(() => {
		encoder = new EncoderSerial();
		supported = encoder.supported;
		refresh();
		const timer = setInterval(refresh, REFRESH_MS);
		// Browsers slow timers in hidden tabs, so stop sending instead of sending late.
		const sendTimer = setInterval(() => { if (encoder && !document.hidden) void sender.tick(encoder.snapshot()); }, SEND_MS);
		return () => { clearInterval(timer); clearInterval(sendTimer); sender.setEnabled(false); void encoder?.dispose(); encoder = null; };
	});

	function connect() { marked = null; void encoder?.connect(); refresh(); }
	async function disconnect() { await encoder?.disconnect(); refresh(); }
	function mark() { marked = view.frame.channels.map((channel: any) => channel.raw); }
</script>

<Card.Root class="bg-card border-border">
	<Card.Header class="border-b border-border">
		<div class="flex items-center justify-between gap-2">
			<Card.Title>Arm encoder</Card.Title>
			<Badge variant={view?.live ? 'default' : 'secondary'}>{label}</Badge>
		</div>
	</Card.Header>
	<Card.Content class="space-y-3 pt-4 text-sm">
		<p class="text-xs text-muted-foreground">Sends readings to ROS as /arm_encoder/joint_angles and /arm_encoder/joint_values. This does not move the arm.</p>

		{#if !supported}
			<p class="text-xs text-red-400">This browser can't read USB serial here. Open http://localhost:5173 in Chrome on the computer the encoder is plugged into.</p>
		{:else}
			<div class="flex gap-2">
				{#if status === 'connected'}
					<Button variant="secondary" size="sm" onclick={disconnect}><Unplug class="w-4 h-4 mr-2" />Disconnect</Button>
					<Button variant="secondary" size="sm" onclick={mark} disabled={!view.live}><Crosshair class="w-4 h-4 mr-2" />Mark position</Button>
				{:else}
					<Button size="sm" onclick={connect} disabled={status === 'connecting'}><Usb class="w-4 h-4 mr-2" />Connect encoder</Button>
				{/if}
			</div>
		{/if}
		<div class="flex items-center justify-between gap-2 text-xs">
			<label for="send-encoder">Send to rover</label>
			<div class="flex items-center gap-2">
				<span class="text-muted-foreground">{!sending ? 'Off' : $apiStatus !== 'connected' ? 'Rover API not connected' : !view?.live ? 'Waiting for encoder' : sendError ? 'Failing' : `${sent} sent`}</span>
				<ToggleSwitch id="send-encoder" bind:checked={sending} />
			</div>
		</div>
		{#if sending && sendError}<p class="text-xs text-red-400 break-words" role="alert">Rover did not accept the readings: {sendError}</p>{/if}
		{#if view?.error}<p class="text-xs text-red-400 break-words" role="alert">{view.error}</p>{/if}

		{#if status === 'connected' && !view.live}
			<p class="text-xs text-amber-500 break-words" role="status">
				{#if view.bytes === 0}
					Port is open, but the ESP32 is sending nothing. Press its EN button or unplug it and plug it back in.
				{:else if !view.frame}
					The ESP32 is sending something other than encoder lines. Upload the esp32dev firmware. Last line: <span class="font-mono">{view.lastRejected || '(unreadable)'}</span>
				{:else}
					Readings have stopped.
				{/if}
			</p>
		{/if}
		{#if view?.frame}
			<table class="w-full text-xs" class:opacity-50={!view.live}>
				<thead class="text-muted-foreground">
					<tr>
						<th class="text-left font-normal pb-1">Encoder</th>
						<th class="text-right font-normal pb-1">Angle</th>
						<th class="text-right font-normal pb-1">Raw</th>
						<th class="text-right font-normal pb-1">Since mark</th>
						<th class="text-right font-normal pb-1">Magnet</th>
					</tr>
				</thead>
				<tbody>
					{#each rows as row (row.index)}
						<tr class="border-t border-border" class:text-green-400={row.moved}>
							<td class="py-1">{row.channel.name}</td>
							{#if row.channel.raw === null}
								<td class="py-1 text-right text-red-400" colspan="4">Not connected</td>
							{:else}
								<td class="py-1 text-right font-mono">{row.channel.degrees.toFixed(1)}°</td>
								<td class="py-1 text-right font-mono">{row.channel.raw}</td>
								<td class="py-1 text-right font-mono">{row.change === null ? '—' : `${row.change > 0 ? '+' : ''}${row.change.toFixed(1)}°`}</td>
								<td class="py-1 text-right" class:text-red-400={!row.channel.magnet}>{row.channel.magnet ? 'OK' : 'Missing'}</td>
							{/if}
						</tr>
					{/each}
				</tbody>
			</table>
			<p class="text-xs text-muted-foreground">{view.rateHz} readings/s · {view.rejected} bad lines · {view.missed} missed</p>
		{/if}
	</Card.Content>
</Card.Root>
