use super::redact::report;
use crate::context::Context;
use crate::protocol::StepFailure;

/// Why a step did not succeed. Its output is redacted before it is stored here.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct Failure {
    pub code: &'static str,
    exit_code: Option<i32>,
    output: Option<String>,
    truncated: bool,
}

impl Failure {
    pub fn new(code: &'static str) -> Self {
        Self::exited(code, None)
    }

    pub fn exited(code: &'static str, exit_code: Option<i32>) -> Self {
        Self {
            code,
            exit_code,
            output: None,
            truncated: false,
        }
    }

    pub fn with_output(mut self, context: &Context, text: &str) -> Self {
        let (output, truncated) = report(context, text);
        self.output = (!output.is_empty()).then_some(output);
        self.truncated = truncated;
        self
    }

    pub fn cut(mut self, truncated: bool) -> Self {
        self.truncated |= truncated;
        self
    }

    pub fn at(self, stage: &str) -> StepFailure {
        StepFailure {
            code: self.code.to_owned(),
            stage: stage.to_owned(),
            exit_code: self.exit_code,
            output: self.output,
            truncated: self.truncated,
        }
    }
}

impl From<&'static str> for Failure {
    fn from(code: &'static str) -> Self {
        Self::new(code)
    }
}
