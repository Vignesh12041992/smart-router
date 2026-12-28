# Running the Laya eval (first-time guide)

## What is Laya?

Smart Router has two ways to read a prompt and pick a tier (`micro`, `general`, `coder`, `reasoner`):

- **Keyword engine** (built in): counts hint words such as "debug", "prove", "thanks". Fast, but it cannot understand a prompt that has no hint words.
- **Laya**: a small AI model that reads the whole prompt and returns a complexity score and a confidence. It handles prompts like "Our Kafka consumers lag during deploys, what should we check?" that have no obvious keywords.

The keyword engine misses about half of a held-out set of prompts. The Laya eval measures how much better Laya does, and gives the data needed to tune the escalation thresholds (`ESCALATION` in `src/services/router.ts`).

Laya runs on your CPU through ONNX. You do not need the RTX GPU for it. You need about 1.7 GB of disk for the download, about 2.5 GB of free RAM, and internet access to huggingface.co once.

## Steps

1. **Install Node.js 20+** from nodejs.org. Check with `node --version`.
2. **Get the latest code.**
   ```sh
   git clone https://github.com/Vignesh12041992/smart-router.git
   cd smart-router
   ```
   (Already cloned? Run `git pull` instead.)
3. **Install dependencies.** Do NOT set `ONNXRUNTIME_NODE_INSTALL=skip` on this machine; Laya needs it.
   ```sh
   npm install
   ```
4. **Download Laya once** (about 1.7 GB, a few minutes):
   ```sh
   node dist/cli.js download
   ```
   It is stored in `~/.cache/receptron-laya` (Windows: `C:\Users\<you>\.cache\receptron-laya`). If the download asks for a Hugging Face token, create a free one at huggingface.co/settings/tokens and set it first: `export HF_TOKEN=...` (PowerShell: `$env:HF_TOKEN="..."`).
5. **Check it loads:**
   ```sh
   node dist/cli.js doctor
   ```
   It should report the Laya engine as available.
6. **Run the eval** (120 prompts; a few minutes on CPU):
   ```sh
   npm run eval -- --engine laya --sweep --misses
   ```
   If the output says it fell back to the keyword engine, step 4 did not finish: repeat it.
7. **Send me the raw results file:** `evals/results/raw-laya.json`. Attach it to the chat. Also paste the table printed in the terminal if you can.

## Optional: look at the results yourself

Re-score without reloading the model (takes a second):

```sh
npm run eval -- --from evals/results/raw-laya.json --set holdout
npm run eval -- --from evals/results/raw-laya.json --set original
```

Read it like this:
- **exact %**: prompts that landed on the tier they were labelled with.
- **UNDER**: sent to a cheaper model than needed. This is the quality risk, so keep it low.
- **over**: sent to a more expensive model than needed. This is wasted money.
- **cost vs always-Opus**: lower is cheaper, but only compare it together with UNDER.

For the keyword engine the held-out set scored 50% exact (5 UNDER, 3 over, 64% of the always-Opus cost). Laya should beat that.

## If something goes wrong

| Problem | Fix |
| --- | --- |
| `onnxruntime-node` fails to install | Use Node 20 or 22 LTS, delete `node_modules`, run `npm install` again. |
| Download fails or is very slow | Retry `node dist/cli.js download`; set `HF_TOKEN`; check a proxy or firewall is not blocking huggingface.co. |
| "Could not load Laya model" | Make sure step 4 finished (the cache folder should hold several files). Delete the folder and download again. |
| Out of memory | Close other programs; Laya needs about 2.5 GB free. |
