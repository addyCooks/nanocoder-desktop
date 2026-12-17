import AVFoundation
import Speech

@main
struct Dictation {
    static func main() async {
        do {
            try await record()
        } catch {
            exit(1)
        }
    }

    static func send(_ tag: String, _ text: String) throws {
        let json = try JSONEncoder().encode(text)
        FileHandle.standardOutput.write(Data(tag.utf8) + json + Data([10]))
    }

    static func record() async throws {
        guard SpeechTranscriber.isAvailable else { exit(2) }
        let english = await SpeechTranscriber.installedLocales.filter { $0.language.languageCode == "en" }
        guard let locale = english.first(where: { $0.region == Locale.current.region })
            ?? english.first(where: { $0.region == "US" }) ?? english.first else { exit(2) }
        let transcriber = SpeechTranscriber(locale: locale, preset: .progressiveTranscription)
        let analyzer = SpeechAnalyzer(modules: [transcriber])
        guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) else { exit(2) }
        let result = Task {
            var text = ""
            for try await segment in transcriber.results {
                let next = text + String(segment.text.characters)
                if segment.isFinal { text = next }
                try send("partial:", next)
            }
            return text
        }
        let (input, stream) = AsyncStream.makeStream(of: AnalyzerInput.self, bufferingPolicy: .bufferingOldest(128))
        try await analyzer.start(inputSequence: input)
        let engine = AVAudioEngine()
        let mic = engine.inputNode
        let source = mic.outputFormat(forBus: 0)
        guard source.sampleRate > 0, source.channelCount > 0,
              let converter = AVAudioConverter(from: source, to: format) else { exit(3) }
        mic.installTap(onBus: 0, bufferSize: 4096, format: source) { buffer, _ in
            let frames = ceil(Double(buffer.frameLength) * format.sampleRate / source.sampleRate)
            guard let converted = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames)) else { exit(3) }
            var supplied = false
            let status = converter.convert(to: converted, error: nil) { _, flag in
                if supplied {
                    flag.pointee = .noDataNow
                    return nil
                }
                supplied = true
                flag.pointee = .haveData
                return buffer
            }
            if status == .error { exit(3) }
            if converted.frameLength > 0, case .dropped = stream.yield(AnalyzerInput(buffer: converted)) { exit(3) }
        }
        try engine.start()
        FileHandle.standardOutput.write(Data("ready\n".utf8))
        let command = await Task.detached { readLine() }.value
        engine.stop()
        mic.removeTap(onBus: 0)
        guard command == "finish" else { exit(4) }
        stream.finish()
        try await analyzer.finalizeAndFinishThroughEndOfInput()
        let text = try await result.value
        try send("final:", text)
    }
}
