import asyncio
import time
import unittest
from unittest.mock import patch
import numpy as np
from deployment import parakeet_batch_api as api


class Recovery(unittest.IsolatedAsyncioTestCase):
    async def test_isolate_retry(self):
        loop = asyncio.get_running_loop()
        jobs = [api.Job(np.zeros(1000, dtype=np.float32), loop.create_future(), time.monotonic()) for _ in range(4)]
        jobs[2].reply.cancel()
        jobs[3].queued -= 5
        def infer(model, batch):
            if len(batch) > 1 or batch[0].reply is jobs[1].reply:
                raise RuntimeError('bad input')
            self.assertEqual(len(batch[0].audio), 7400)
            return ['ok']
        with patch.object(api, 'infer', side_effect=infer) as mock:
            await api.run_batch(None, jobs)
            self.assertEqual(mock.call_count, 3)
        self.assertEqual(jobs[0].reply.result(), 'ok')
        self.assertTrue(jobs[2].reply.cancelled())
        for i in (1, 3):
            self.assertIsInstance(jobs[i].reply.exception(), RuntimeError)

    def test_token_fallback(self):
        from unittest.mock import Mock
        for failed in (True, False):
            decoder = Mock(preserve_word_confidence=True, preserve_token_confidence=False)
            def decode(*args, **kwargs):
                if decoder.preserve_word_confidence:
                    raise RuntimeError("word-level confidence aggregation")
                self.assertTrue(decoder.preserve_token_confidence)
                if failed:
                    raise RuntimeError("other")
                return ["decoded"]
            decoder.rnnt_decoder_predictions_tensor.side_effect = decode
            if failed:
                with self.assertRaisesRegex(RuntimeError, 'other'):
                    api.decode_batch(decoder, None, None, 1)
            else:
                self.assertEqual(api.decode_batch(decoder, None, None, 1), (["decoded"], True))
            self.assertTrue(decoder.preserve_word_confidence)
            self.assertFalse(decoder.preserve_token_confidence)
            with self.assertRaisesRegex(RuntimeError, 'word-level'):
                api.decode_batch(decoder, None, None, 2)

    async def test_success(self):
        jobs = [api.Job(np.zeros(300), asyncio.get_running_loop().create_future(), time.monotonic()) for _ in range(2)]
        with patch.object(api, 'infer', return_value=['one','two']) as mock:
            await api.run_batch(None, jobs)
            mock.assert_called_once()
        self.assertEqual([job.reply.result() for job in jobs], ['one','two'])


if __name__ == '__main__':
    unittest.main()
