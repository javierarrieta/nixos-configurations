class IntervalSet:
    def __init__(self, intervals=()):
        raise NotImplementedError

    @property
    def intervals(self):
        raise NotImplementedError

    def add(self, start, end):
        raise NotImplementedError

    def remove(self, start, end):
        raise NotImplementedError

    def contains(self, x):
        raise NotImplementedError
