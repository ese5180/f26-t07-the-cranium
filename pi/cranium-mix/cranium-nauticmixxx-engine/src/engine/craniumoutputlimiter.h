#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <cstring>

// Stereo-linked sample-peak limiter. A 2 ms audio lookahead and 1 ms gain
// average avoid gain steps; 50 ms hold and 200 ms release avoid cycle-by-cycle bass modulation.
// The peak window contains each delayed sample for EVERY contributing smoothed
// gain, so gain smoothing cannot overshoot the ceiling. No allocation/locks.
class CraniumOutputLimiter {
  public:
    static constexpr float kCeiling=0.891250938f; // -1 dBFS sample peak
    CraniumOutputLimiter() { reset(44100); }
    void reset(int sampleRate) {
        m_sampleRate=std::max(1000,sampleRate);
        m_attack=std::clamp(int(std::lround(m_sampleRate*.001)),1,kMaxAttack);
        m_delay=2*m_attack;m_ringLength=m_delay+1;
        m_audio.fill({0,0});m_gains.fill(1);m_gainSum=m_attack;
        m_write=m_gainWrite=m_head=m_tail=0;m_index=0;m_envelope=1;
        m_hold=0;m_holdMax=int(.05*m_sampleRate);
        m_release=std::exp(-1.0/(.200*m_sampleRate));m_minGain=1;
    }
    // The engine is built with fast-math: std::isfinite may be optimized away.
    static float finiteOrZero(float value) {
        std::uint32_t bits;std::memcpy(&bits,&value,sizeof(bits));
        return (bits&0x7f800000u)==0x7f800000u?0.0f:value;
    }
    int delayFrames() const {return m_delay;}
    float minimumGain() const {return m_minGain;}
    void process(float* data,int frames,int sampleRate,int stride=2,int channels=2) {
        if(sampleRate!=m_sampleRate)reset(sampleRate);
        m_minGain=1;
        for(int frame=0;frame<frames;++frame) {
            auto* current=data+frame*stride;
            const float left=finiteOrZero(current[0]);
            const float right=channels>1?finiteOrZero(current[1]):left;
            const float peak=std::max(std::abs(left),std::abs(right));
            m_audio[m_write]={left,right};
            while(m_head!=m_tail&&m_peaks[m_head].index+std::uint64_t(m_delay)<m_index)m_head=next(m_head);
            while(m_head!=m_tail) {
                const int last=(m_tail+kCapacity-1)%kCapacity;
                if(m_peaks[last].peak>peak)break;
                m_tail=last;
            }
            m_peaks[m_tail]={peak,m_index};m_tail=next(m_tail);
            const double largest=m_peaks[m_head].peak;
            const double target=largest>kCeiling?kCeiling/largest:1.0;
            if(target<=m_envelope){m_envelope=target;m_hold=m_holdMax;}
            else if(m_hold>0)--m_hold;
            else m_envelope=std::min(target,m_release*m_envelope+(1-m_release)*target);
            m_gainSum+=m_envelope-m_gains[m_gainWrite];m_gains[m_gainWrite]=m_envelope;
            if(++m_gainWrite==m_attack)m_gainWrite=0;
            float gain=float(std::clamp(m_gainSum/m_attack,0.0,1.0));
            const int read=(m_write+1)%m_ringLength;
            // Protect the mathematical bound against floating-point drift,
            // including pathological but finite input amplitudes.
            const float delayedPeak=std::max(std::abs(m_audio[read][0]),std::abs(m_audio[read][1]));
            if(double(gain)*delayedPeak>kCeiling)gain=std::min(gain,kCeiling/delayedPeak);
            m_minGain=std::min(m_minGain,gain);
            current[0]=m_audio[read][0]*gain;
            if(channels>1)current[1]=m_audio[read][1]*gain;
            m_write=read;++m_index;
        }
    }
  private:
    static constexpr int kMaxAttack=1024,kCapacity=2*kMaxAttack+3;
    struct Peak {float peak=0;std::uint64_t index=0;};
    static int next(int position){return (position+1)%kCapacity;}
    std::array<std::array<float,2>,kCapacity>m_audio{};
    std::array<Peak,kCapacity>m_peaks{};
    std::array<double,kMaxAttack>m_gains{};
    int m_sampleRate=0,m_attack=0,m_delay=0,m_ringLength=0,m_write=0,m_gainWrite=0,m_head=0,m_tail=0,m_hold=0,m_holdMax=0;
    std::uint64_t m_index=0;
    double m_envelope=1,m_release=0,m_gainSum=0;
    float m_minGain=1;
};
