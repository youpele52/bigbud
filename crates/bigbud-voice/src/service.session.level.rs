pub(super) fn rms_level(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    (samples.iter().map(|sample| sample * sample).sum::<f32>() / samples.len() as f32)
        .sqrt()
        .clamp(0.0, 1.0)
}

#[cfg(test)]
mod tests {
    use super::rms_level;

    #[test]
    fn levels_are_bounded_and_silence_is_zero() {
        assert_eq!(rms_level(&[]), 0.0);
        assert_eq!(rms_level(&[0.0, 0.0]), 0.0);
        assert_eq!(rms_level(&[-1.0, 1.0]), 1.0);
    }
}
