import asyncio
import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import time
import unittest

from aiohttp import web

SPEC = importlib.util.spec_from_file_location("capacity", Path(__file__).with_name("benchmark-capacity.py"))
capacity = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = capacity
SPEC.loader.exec_module(capacity)


class Prompts:
    def get(self, workload, request_id):
        return [10, 11, 12], 4

    def turn(self, conversation, turn):
        return [10, 11, 12], 4, 2 if turn else 0


class CapacityTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.active = self.peak = 0
        self.arrived, self.ended = [], []
        self.delay, self.behavior, self.slow_first = .015, "ok", False
        self.slow_ended = None
        self.case_number = 0
        self.salts, self.payloads = [], []
        self.timings, self.finish = None, "length"
        app = web.Application()
        app.router.add_post("/v1/completions", self.respond)
        app.router.add_get("/metrics", lambda _: web.Response(text="vllm:num_requests_running 1\nvllm:kv_cache_usage_perc 0.2\n"))
        self.server = web.AppRunner(app)
        await self.server.setup()
        self.site = web.TCPSite(self.server, "127.0.0.1", 0)
        await self.site.start()
        self.url = "http://127.0.0.1:" + str(self.site._server.sockets[0].getsockname()[1])

    async def asyncTearDown(self):
        await self.server.cleanup()
        self.tmp.cleanup()

    async def respond(self, request):
        self.active += 1
        self.peak = max(self.peak, self.active)
        self.arrived.append(time.monotonic())
        try:
            payload = await request.json()
            self.salts.append(payload.get('cache_salt'))
            self.payloads.append(payload)
            if self.behavior == "http":
                return web.Response(status=503, text="private-error-body-never-persist")
            response = web.StreamResponse(headers={"Content-Type":"text/event-stream"})
            await response.prepare(request)
            slow = self.slow_first and payload.get("seed") == 12345
            await asyncio.sleep(.25 if slow else self.delay)
            if self.behavior == "sse_error":
                await response.write(b'data: {"error":{"message":"secret-value"}}\n\n')
            else:
                usage = {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":4}}
                if self.timings:
                    usage["timings"] = self.timings
                frames = [json.dumps({"choices":[{"text":"private-output-\u96ea", "finish_reason":None}]}),
                          json.dumps({"choices":[{"text":"second-chunk", "finish_reason":self.finish}]}),
                          json.dumps(usage), "[DONE]"]
                if self.behavior == "missing_usage":
                    frames.pop(2)
                if self.behavior == "truncated":
                    frames.pop()
                if self.behavior == "abort":
                    frames[1] = json.dumps({"choices":[{"text":"second-chunk", "finish_reason":"abort"}]})
                if self.behavior == "no_content":
                    frames[0] = json.dumps({"choices":[{"text":"", "finish_reason":None}]})
                    frames[1] = json.dumps({"choices":[{"text":"", "finish_reason":"length"}]})
                for frame in frames:
                    block = ("data: " + frame + "\r\n\r\n").encode()
                    if self.behavior == "fragmented":
                        for i in range(0, len(block), 7):
                            await response.write(block[i:i+7])
                    else:
                        await response.write(block)
                    await asyncio.sleep(.002)
            await response.write_eof()
            return response
        except (ConnectionResetError, asyncio.CancelledError):
            return web.Response()
        finally:
            self.active -= 1
            self.ended.append(time.monotonic())
            if self.slow_first and payload.get("seed") == 12345:
                self.slow_ended = time.monotonic()

    async def run_case(self, **overrides):
        self.case_number += 1
        config = capacity.Config(name="case" + str(self.case_number), url=self.url, duration=2,
                                 wall_seconds=5, collect_gpu=False, **overrides)
        writer = capacity.Writer(self.tmp.name, config)
        runner = capacity.Runner(config, Prompts(), writer, api_key="super-secret-credential")
        async def no_metrics(_):
            await runner.stop.wait()
        runner.metrics = no_metrics
        result = await runner.run()
        return result, runner

    async def test_continuous_refill_and_actual_usage_not_chunks(self):
        self.slow_first = True
        result, runner = await self.run_case(concurrency=3, max_requests=12)
        self.assertEqual(result["successful"], 12)
        self.assertEqual(result["total_output_tokens"], 48)
        self.assertEqual(result["peak_outstanding"], 3)
        self.assertGreaterEqual(self.peak, 2)
        self.assertLess(self.arrived[3], self.slow_ended)
        self.assertTrue(all(r["completion_tokens"] == 4 and r["chunk_count"] == 2 for r in runner.records))
        self.assertTrue(result["all_outcomes_accounted"])
        self.assertEqual(len(set(self.salts)), 12)
        self.assertTrue(all(isinstance(salt,str) and len(salt)==64 for salt in self.salts))

    async def test_open_loop_queue_bound_and_explicit_drops(self):
        self.delay = .12
        result, runner = await self.run_case(concurrency=2, arrival_rate=1000, max_backlog=3, request_deadline=.05)
        self.assertLessEqual(result["peak_outstanding"], 2)
        self.assertLessEqual(result["peak_client_backlog"], 3)
        self.assertGreater(result["outcome_counts"].get("client_drop", 0), 0)
        self.assertTrue(result["all_outcomes_accounted"])

    async def test_open_loop_deadline_includes_time_in_client_queue(self):
        self.delay = .12
        result, runner = await self.run_case(concurrency=1, arrival_rate=50, max_backlog=3,
                                             request_deadline=.05, max_requests=12)
        self.assertGreater(result["outcome_counts"].get("deadline", 0), 0)
        self.assertTrue(result["all_outcomes_accounted"])
        self.assertEqual(result['outcomes'], 12)
        for row in runner.records:
            if row["outcome"] == "deadline":
                self.assertLess(row["ended_s"] - row["scheduled_s"], .3)

    async def test_wall_limit_preserves_partial_and_cancels_all(self):
        self.delay = 1.5
        config = capacity.Config(url=self.url, concurrency=4, duration=2, wall_seconds=.1, collect_gpu=False)
        runner = capacity.Runner(config, Prompts(), capacity.Writer(self.tmp.name, config))
        result = await runner.run()
        self.assertLess(result["elapsed_s"], 1)
        self.assertEqual(result["outcomes"], 4)
        self.assertTrue(result["all_outcomes_accounted"])
        self.assertEqual(result["stopped"], "stage_wall_deadline")
        self.assertEqual(json.loads((Path(self.tmp.name) / "capacity.summary.json").read_text())["outcomes"], 4)

    async def test_protocol_failures_never_count_as_success(self):
        for behavior, outcome in [("http", "http_error"), ("sse_error", "sse_error"),
                                  ("missing_usage", "incomplete_stream"), ("truncated", "incomplete_stream"),
                                  ("abort", "incomplete_stream"), ("no_content", "incomplete_stream")]:
            with self.subTest(behavior=behavior):
                self.behavior = behavior
                result, _ = await self.run_case(max_requests=1)
                self.assertEqual(result["success_rate"], 0)
                self.assertEqual(result["outcome_counts"], {outcome:1})

    async def test_censored_output_accounting_never_uses_chunk_count_as_tokens(self):
        self.behavior = 'missing_usage'
        result, runner = await self.run_case(max_requests=1)
        row = runner.records[0]
        self.assertFalse(row['usage_observed'])
        self.assertIsNone(row['observed_completion_tokens'])
        self.assertIn('unknown_censored', row['output_token_accounting'])
        self.assertEqual(row['chunk_count'], 2)
        self.behavior = 'truncated'
        result, runner = await self.run_case(max_requests=1)
        row = runner.records[0]
        self.assertTrue(row['usage_observed'])
        self.assertEqual(row['observed_completion_tokens'], 4)
        self.assertEqual(row['output_token_accounting'], 'observed_usage_incomplete_or_censored')

    async def test_fragmented_network_sse_reports_actual_tokens(self):
        self.behavior = "fragmented"
        result, _ = await self.run_case(max_requests=1)
        self.assertEqual(result["successful"], 1)
        self.assertEqual(result["total_output_tokens"], 4)

    async def test_artifacts_omit_credentials_prompts_and_responses(self):
        await self.run_case(max_requests=1)
        content = "".join(p.read_text() for p in Path(self.tmp.name).iterdir())
        for private in ("super-secret-credential", "private-output", "second-chunk", "Authorization", "Bearer"):
            self.assertNotIn(private, content)

    async def test_controller_cancellation_still_writes_summary(self):
        self.delay = .3
        config = capacity.Config(url=self.url, concurrency=2, duration=1, collect_gpu=False)
        runner = capacity.Runner(config, Prompts(), capacity.Writer(self.tmp.name, config))
        task = asyncio.create_task(runner.run())
        await asyncio.sleep(.03)
        task.cancel()
        result = await task
        self.assertEqual(result["stopped"], "controller_cancelled")
        self.assertTrue(result["all_outcomes_accounted"])

    def test_fragmented_multiline_sse_and_oversized_limit(self):
        decoder = capacity.SSE()
        events = []
        for b in 'data: {"text":"\u96ea"}\r\n\r\n'.encode():
            events.extend(decoder.feed(bytes([b])))
        self.assertEqual(json.loads(events[0]), {"text":"\u96ea"})
        self.assertEqual(decoder.feed(b"data: one\ndata: two\n\n"), ["one\ntwo"])
        with self.assertRaises(ValueError):
            decoder.feed(b"x" * (2 * 1024 * 1024 + 1))

    async def test_hyperflare_requests_omit_min_tokens_and_keep_forced_length(self):
        await self.run_case(concurrency=1, max_requests=2)
        self.assertTrue(all(p["min_tokens"] == 4 and p["ignore_eos"] for p in self.payloads))
        self.payloads.clear()
        result, _ = await self.run_case(concurrency=1, max_requests=2, engine="hyperflare")
        self.assertEqual(result["successful"], 2)
        self.assertTrue(all("min_tokens" not in p and p["ignore_eos"] and p["max_tokens"] == 4 for p in self.payloads))

    async def test_multiturn_runs_turns_in_order_and_shares_one_salt_per_conversation(self):
        result, runner = await self.run_case(concurrency=2, max_requests=12, workload="multiturn",
                                             scenario_kind="multiturn", turns=3)
        self.assertEqual(result["successful"], 12)
        self.assertEqual(len(set(self.salts)), 4)
        for conversation in range(4):
            rows = [r for r in runner.records if r["conversation"] == conversation]
            self.assertEqual([r["turn"] for r in rows], [0, 1, 2])
            self.assertTrue(all(a["ended_s"] <= b["submitted_s"] for a, b in zip(rows, rows[1:])))
        self.assertEqual(result["by_turn"]["0"]["shared_prefix_tokens_p50"], 0)
        self.assertEqual(result["by_turn"]["2"]["shared_prefix_tokens_p50"], 2)
        self.assertEqual(result["by_turn"]["1"]["successful"], 4)

    async def test_real_text_stops_naturally_and_sends_the_sampling_settings(self):
        self.finish = "stop"
        result, runner = await self.run_case(concurrency=1, max_requests=3, workload="chat", force_length=False,
                                             scenario_kind="speculation", temperature=.7, top_p=.95, top_k=20)
        self.assertEqual(result["successful"], 3)
        for p in self.payloads:
            self.assertFalse(p["ignore_eos"])
            self.assertNotIn("min_tokens", p)
            self.assertEqual((p["temperature"], p["top_p"], p["top_k"]), (.7, .95, 20))
        self.assertEqual(result["finish_reasons"], {"stop": 3})
        self.assertEqual(result["completion_tokens"]["p50"], 4)
        self.assertGreater(result["decode_tokens_s"]["p50"], 0)
        self.assertTrue(result["limit_line_a_pass"])
        self.assertIsNone(result["speculation"])
        self.assertEqual(len(set(self.salts)), 3)
        self.assertTrue(result["cache_isolation"].startswith("unique session/scenario/request"))
        self.payloads.clear()
        await self.run_case(concurrency=1, max_requests=1)
        self.assertEqual(self.payloads[0]["temperature"], 0)
        self.assertTrue("top_p" not in self.payloads[0] and "top_k" not in self.payloads[0])

    async def test_draft_acceptance_comes_from_request_timings(self):
        self.timings = {"predicted_n": 4, "draft_n": 10, "draft_n_accepted": 7}
        result, runner = await self.run_case(concurrency=1, max_requests=4, engine="hyperflare")
        self.assertEqual(result["speculation"], {"source": "request timings", "requests_reporting": 4,
                                                 "draft_tokens": 40, "accepted_draft_tokens": 28, "acceptance_rate": .7})
        self.assertTrue(all(r["draft_tokens"] == 10 for r in runner.records))

    def test_draft_acceptance_comes_from_engine_counters_when_requests_do_not_report_it(self):
        first = {'vllm:spec_decode_num_draft_tokens_total{model_name="m"}': 100.0,
                 'vllm:spec_decode_num_accepted_tokens_total{model_name="m"}': 60.0,
                 'vllm:spec_decode_num_accepted_tokens_per_pos_total{position="0"}': 60.0,
                 'vllm:generation_tokens_total{model_name="m"}': 5.0}
        last = {**first, 'vllm:spec_decode_num_draft_tokens_total{model_name="m"}': 300.0,
                'vllm:spec_decode_num_accepted_tokens_total{model_name="m"}': 210.0,
                'vllm:spec_decode_num_accepted_tokens_per_pos_total{position="0"}': 210.0,
                'vllm:generation_tokens_total{model_name="m"}': 900.0}
        deltas, summary = capacity.speculation_from_counters(first, last)
        self.assertEqual(summary, {"source": "engine counters", "draft_tokens": 200.0,
                                   "accepted_draft_tokens": 150.0, "acceptance_rate": .75})
        self.assertEqual(len(deltas), 3)
        self.assertEqual(capacity.speculation_from_counters(first, first), ({}, None))
        flare = {'flare_speculative_drafts_total{depth="7"}': 9.0}
        deltas, summary = capacity.speculation_from_counters({'flare_speculative_drafts_total{depth="7"}': 1.0}, flare)
        self.assertEqual((deltas, summary), ({'flare_speculative_drafts_total{depth="7"}': 8.0}, None))

    def test_real_text_prompts_are_real_sentences_seeded_and_never_forced(self):
        class Tokenizer:
            def apply_chat_template(self, messages, **_):
                return "<user>" + messages[-1]["content"] + "<assistant>"
            def encode(self, text, **_):
                return [ord(c) for c in text]
            def decode(self, ids, **_):
                return "".join(chr(i) for i in ids)
        texts = {}
        for name in capacity.REAL_TEXT:
            prompts = capacity.Prompts(Tokenizer(), 7, size=40, workloads=(name,))
            again = capacity.Prompts(Tokenizer(), 7, size=40, workloads=(name,))
            self.assertEqual(prompts.items, again.items)
            self.assertEqual(list(prompts.items), [name])
            texts[name] = [Tokenizer().decode(ids) for ids, output in prompts.items[name]]
            self.assertTrue(all(output == capacity.REAL_TEXT[name] for _, output in prompts.items[name]))
            self.assertTrue(all(t.startswith("<user>") and t.endswith("<assistant>") and "{" not in t for t in texts[name]))
            self.assertGreater(len(set(texts[name])), 20)
        self.assertTrue(all(len(t.split()) > 500 for t in texts["summary"]))
        self.assertNotEqual(capacity.Prompts(Tokenizer(), 8, size=40, workloads=("chat",)).items["chat"],
                            capacity.Prompts(Tokenizer(), 7, size=40, workloads=("chat",)).items["chat"])
        for config in (capacity.Config(workload="chat"), capacity.Config(workload="code", force_length=False, arrival_rate=1),
                       capacity.Config(temperature=3), capacity.Config(top_p=0), capacity.Config(top_k=-1)):
            with self.assertRaises(ValueError):
                config.validate()
        args = capacity.parser().parse_args(["--workload", "summary", "--natural-stop", "--temperature", ".7"])
        self.assertEqual((args.workload, args.force_length, args.temperature), ("summary", False, .7))

    def test_multiturn_is_closed_loop_and_needs_its_scenario_kind(self):
        for config in (capacity.Config(workload="multiturn"), capacity.Config(scenario_kind="multiturn"),
                       capacity.Config(workload="multiturn", scenario_kind="multiturn", arrival_rate=1),
                       capacity.Config(engine="other")):
            with self.assertRaises(ValueError):
                config.validate()

    def test_limit_lines_use_p95_ttft_and_tpot(self):
        config = capacity.Config()
        def rows(ttft, tpot):
            return [{"outcome":"success", "workload":"medium", "completion_tokens":128, "ttft_s":ttft,
                     "e2e_s":4, "avg_tpot_s":tpot} for _ in range(20)]
        both = capacity.aggregate(config, rows(4, .09), 10)
        self.assertTrue(both["limit_line_a_pass"] and both["limit_line_b_pass"])
        only_b = capacity.aggregate(config, rows(8, .15), 10)
        self.assertFalse(only_b["limit_line_a_pass"])
        self.assertTrue(only_b["limit_line_b_pass"])
        self.assertFalse(capacity.aggregate(config, rows(11, .05), 10)["limit_line_b_pass"])
        self.assertFalse(capacity.aggregate(config, rows(1, .25), 10)["limit_line_b_pass"])
        failed = capacity.aggregate(config, rows(1, .05) + [{"outcome":"deadline"}], 10)
        self.assertFalse(failed["limit_line_a_pass"])
        self.assertEqual(both["by_workload"]["medium"]["successful"], 20)

    def test_analysis_reports_highest_passing_concurrency_per_limit_line(self):
        for workload, c, ttft in [("short", 4, 1), ("medium", 4, 1), ("short", 8, 1), ("medium", 8, 7)]:
            config = capacity.Config(name=f"{workload}-c{c}", workload=workload, concurrency=c)
            rows = [{"outcome":"success", "workload":workload, "completion_tokens":128, "ttft_s":ttft,
                     "e2e_s":4, "avg_tpot_s":.03} for _ in range(100)]
            (Path(self.tmp.name) / (config.name + ".summary.json")).write_text(json.dumps(capacity.aggregate(config, rows, 10)))
        lines = capacity.analyze(self.tmp.name)["limit_lines"]
        self.assertEqual(lines["a"], {"short":8, "medium":4, "long":None, "short_and_medium":4})
        self.assertEqual(lines["b"]["short_and_medium"], 8)

    def test_slo_requires_all_outcomes_and_100_requests(self):
        config = capacity.Config()
        good = {"outcome":"success", "completion_tokens":128, "ttft_s":1, "e2e_s":4, "avg_tpot_s":.03}
        rows = [dict(good) for _ in range(100)]
        self.assertTrue(capacity.aggregate(config, rows, 10)["chat_slo_pass"])
        self.assertFalse(capacity.aggregate(config, rows[:99], 10)["chat_slo_pass"])
        self.assertFalse(capacity.aggregate(config, rows, 10, stopped='stage_wall_deadline')["chat_slo_pass"])
        self.assertFalse(capacity.aggregate(config, rows + [{"outcome":"deadline"}] * 2, 10)["chat_slo_pass"])

    async def test_safety_stop_prevents_continued_submission(self):
        self.behavior = "http"
        result, _ = await self.run_case(concurrency=4, max_requests=100)
        self.assertEqual(result["stopped"], "failure_rate_exceeded_5_percent")
        self.assertLessEqual(len(self.arrived), 23)
        self.assertTrue(result["all_outcomes_accounted"])

    def test_analysis_separates_configs_and_excludes_warmup(self):
        good = {"outcome":"success", "completion_tokens":128, "ttft_s":1, "e2e_s":4, "avg_tpot_s":.03}
        for name, workload, seq, c, kind, elapsed in [
            ("short", "short", 256, 8, "capacity", 10),
            ("medium", "medium", 128, 8, "capacity", 10),
            ("warm", "short", 256, 1, "warmup", .01),
        ]:
            config = capacity.Config(name=name, workload=workload, max_num_seqs=seq,
                                     concurrency=c, scenario_kind=kind)
            summary = capacity.aggregate(config, [dict(good) for _ in range(100)], elapsed)
            (Path(self.tmp.name) / (name + ".summary.json")).write_text(json.dumps(summary))
        analysis = capacity.analyze(self.tmp.name)
        self.assertIsNone(analysis["chat_capacity"])
        self.assertEqual(len(analysis["configuration_groups"]), 2)
        self.assertTrue(all(r["chat_capacity"] is None for r in analysis["configuration_groups"].values()))
        self.assertEqual(analysis["configuration_groups"]["unknown|seq=256|batch=0"]["knee"]["short"], 8)
        self.assertTrue((Path(self.tmp.name) / "aggregate.csv").exists())
        (Path(self.tmp.name) / 'scenario-classifications.json').write_text(json.dumps({'short':{'measurement_state':'cold_mixed'}}))
        classified=capacity.analyze(self.tmp.name)
        self.assertNotIn('short',classified['configuration_groups']['unknown|seq=256|batch=0']['knee'])

    def test_writer_refuses_to_overwrite_existing_evidence(self):
        config = capacity.Config()
        writer = capacity.Writer(self.tmp.name, config)
        writer.close({"partial":True})
        with self.assertRaises(FileExistsError):
            capacity.Writer(self.tmp.name, config)

    def test_resume_requires_exact_completed_successful_isolated_evidence(self):
        config = capacity.Config(cache_namespace='session-one')
        summary = {'config':capacity.asdict(config),'outcomes':100,'successful':100,
                   'all_outcomes_accounted':True,'stopped':None,'cache_namespace':'session-one',
                   'cache_isolation':'unique session/scenario/request prefix-cache salts'}
        self.assertTrue(capacity.completed_scenario_matches(summary,config,'session-one'))
        for key,value in [('max_num_seqs',256),('max_num_batched_tokens',8192),('runtime_fingerprint','other'),
                          ('force_length',False),('concurrency',2),('duration',61),('temperature',.7)]:
            changed=json.loads(json.dumps(summary));changed['config'][key]=value
            self.assertFalse(capacity.completed_scenario_matches(changed,config,'session-one'))
        for key,value in [('all_outcomes_accounted',False),('stopped','stage_wall_deadline'),('successful',99),
                          ('cache_namespace','other-session'),('cache_isolation','unknown')]:
            changed={**summary,key:value}
            self.assertFalse(capacity.completed_scenario_matches(changed,config,'session-one'))

    def test_validation_excludes_public_targets_and_unbounded_outstanding(self):
        for config in (capacity.Config(url="https://public.invalid"), capacity.Config(concurrency=1025),
                       capacity.Config(url="http://secret@127.0.0.1"), capacity.Config(request_deadline=181)):
            with self.assertRaises(ValueError):
                config.validate()

    def test_cli_defaults_target_the_4bit_alias_and_checkpoint(self):
        args = capacity.parser().parse_args([])
        self.assertEqual(args.model, "qwen-4bit")
        self.assertEqual(args.tokenizer, "/workspace/qwen-4bit/model")

    def test_cli_accepts_fractional_rates_and_rejects_nonfinite_values(self):
        args = capacity.parser().parse_args(["--arrival-rate", ".75", "--duration", "1.5"])
        self.assertEqual(args.arrival_rate, .75)
        self.assertEqual(args.duration, 1.5)
        for config in (capacity.Config(arrival_rate=float('nan')), capacity.Config(duration=float('inf')),
                       capacity.Config(metrics_interval=0)):
            with self.assertRaises(ValueError):
                config.validate()


if __name__ == "__main__":
    unittest.main()
