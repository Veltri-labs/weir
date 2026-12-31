import { build } from 'esbuild';

// The bot as one file, so the image holds nothing it doesn't run.
await build({
	entryPoints: ['enclave/main.ts'],
	outfile: process.argv[2] ?? 'enclave/out/bot.mjs',
	bundle: true,
	platform: 'node',
	format: 'esm',
	target: 'node22',
	legalComments: 'none',
	banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
	// Test switches, fixed off: whoever runs the machine can't turn them on.
	define: {
		'process.env.WEIR_TEST_PKG': 'undefined',
		'process.env.WEIR_TEST_CONFIG': 'undefined',
		'process.env.TELEGRAM_API_BASE': 'undefined',
		// Another bot's id and site make a test image, with a fingerprint of its own.
		'process.env.WEIR_SITE': /^https:\/\/[a-z0-9.-]+$/.test(process.env.WEIR_SITE ?? '') ? `'${process.env.WEIR_SITE}'` : 'undefined',
		'process.env.WEIR_BOT_ID': /^\d+$/.test(process.env.WEIR_BOT_ID ?? '') ? `'${process.env.WEIR_BOT_ID}'` : 'undefined',
	},
});
